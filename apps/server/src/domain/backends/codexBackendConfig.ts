import type { Backend } from "./backendModel.js";
import { slugifyProviderId } from "./backendValidation.js";

const TABLE_HEADER_RE = /^\s*\[(.+)\]\s*$/;
const KEY_VALUE_RE = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.+?)\s*$/;
const SWITCHBOARD_PROVIDER_HEADER_RE = /^model_providers\.switchboard_[a-z0-9_-]+$/i;

export interface CodexPatchResult {
  content: string;
  providerKey: string;
  capturedOfficialModel: string | null | undefined;
}

export interface CodexConfigInspection {
  model: string | null;
  modelProvider: string | null;
  modelContextWindow: number | null;
}

interface TomlSections {
  rootLines: string[];
  sections: Array<{ header: string; lines: string[] }>;
}

export function applyCodexCustomProvider(
  rawToml: string | null,
  profile: Backend,
  alreadyInCustomMode: boolean,
): CodexPatchResult {
  const normalized = normalizeNewlines(rawToml ?? "");
  const parsed = splitTomlSections(normalized);
  const existingModel = readRootStringKey(parsed.rootLines, "model");
  const capturedOfficialModel = alreadyInCustomMode ? undefined : existingModel;
  const providerKey = slugifyProviderId(profile.id);

  let rootLines = upsertRootKey(parsed.rootLines, "model", formatTomlString(profile.modelName));
  rootLines = upsertRootKey(rootLines, "model_provider", formatTomlString(providerKey));
  if (profile.maxContextLength !== null) {
    rootLines = upsertRootKey(rootLines, "model_context_window", String(profile.maxContextLength));
  } else {
    rootLines = removeRootKey(rootLines, "model_context_window");
  }

  const preservedSections = parsed.sections.filter(
    (section) => !SWITCHBOARD_PROVIDER_HEADER_RE.test(section.header),
  );

  const wireApi = profile.codexWireApi ?? "responses";
  const providerLines = [
    `[model_providers.${providerKey}]`,
    `name = ${formatTomlString(profile.name)}`,
    `base_url = ${formatTomlString(profile.baseUrl)}`,
    `experimental_bearer_token = ${formatTomlString(profile.authToken)}`,
    `wire_api = ${formatTomlString(wireApi)}`,
  ];

  preservedSections.push({
    header: `model_providers.${providerKey}`,
    lines: providerLines,
  });

  return {
    content: renderTomlSections(rootLines, preservedSections),
    providerKey,
    capturedOfficialModel,
  };
}

export function applyCodexOfficialAccount(
  rawToml: string | null,
  restoreModel: string | null | undefined,
): string {
  const normalized = normalizeNewlines(rawToml ?? "");
  const parsed = splitTomlSections(normalized);

  let rootLines = removeRootKey(parsed.rootLines, "model_provider");
  rootLines = removeRootKey(rootLines, "model_context_window");

  if (restoreModel !== undefined) {
    if (restoreModel === null) {
      rootLines = removeRootKey(rootLines, "model");
    } else {
      rootLines = upsertRootKey(rootLines, "model", formatTomlString(restoreModel));
    }
  }

  const preservedSections = parsed.sections.filter(
    (section) => !SWITCHBOARD_PROVIDER_HEADER_RE.test(section.header),
  );

  return renderTomlSections(rootLines, preservedSections);
}

export function inspectCodexConfig(rawToml: string | null): CodexConfigInspection {
  if (rawToml === null || rawToml.trim().length === 0) {
    return { model: null, modelProvider: null, modelContextWindow: null };
  }
  const parsed = splitTomlSections(normalizeNewlines(rawToml));
  const model = readRootStringKey(parsed.rootLines, "model");
  const modelProvider = readRootStringKey(parsed.rootLines, "model_provider");
  const rawWindow = readRootRawKey(parsed.rootLines, "model_context_window");
  const windowNum = rawWindow !== null ? Number(rawWindow.replace(/_/g, "")) : NaN;

  return {
    model,
    modelProvider,
    modelContextWindow: Number.isInteger(windowNum) && windowNum > 0 ? windowNum : null,
  };
}

function normalizeNewlines(input: string): string {
  return input.replace(/\r\n/g, "\n");
}

function splitTomlSections(content: string): TomlSections {
  if (content.length === 0) {
    return { rootLines: [], sections: [] };
  }
  const lines = content.split("\n");
  // Drop a single trailing empty element produced by trailing newline
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const rootLines: string[] = [];
  const sections: Array<{ header: string; lines: string[] }> = [];
  let current: { header: string; lines: string[] } | null = null;

  for (const line of lines) {
    const headerMatch = TABLE_HEADER_RE.exec(line);
    if (headerMatch && !line.trim().startsWith("[[")) {
      const header = (headerMatch[1] ?? "").trim();
      current = { header, lines: [line] };
      sections.push(current);
      continue;
    }
    if (current) {
      current.lines.push(line);
    } else {
      rootLines.push(line);
    }
  }

  return { rootLines, sections };
}

function readRootRawKey(rootLines: string[], key: string): string | null {
  for (const line of rootLines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      continue;
    }
    const match = KEY_VALUE_RE.exec(line);
    if (match && match[1] === key) {
      return stripInlineComment(match[2] ?? "").trim();
    }
  }
  return null;
}

function readRootStringKey(rootLines: string[], key: string): string | null {
  const raw = readRootRawKey(rootLines, key);
  if (raw === null) {
    return null;
  }
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1);
  }
  return raw;
}

function stripInlineComment(value: string): string {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === "#" && !inDouble && !inSingle) {
      return value.slice(0, i);
    }
  }
  return value;
}

function upsertRootKey(rootLines: string[], key: string, formattedValue: string): string[] {
  const next = [...rootLines];
  const assignment = `${key} = ${formattedValue}`;
  for (let i = 0; i < next.length; i += 1) {
    const line = next[i] ?? "";
    if (line.trim().startsWith("#")) {
      continue;
    }
    const match = KEY_VALUE_RE.exec(line);
    if (match && match[1] === key) {
      next[i] = assignment;
      return next;
    }
  }

  let insertAt = next.length;
  while (insertAt > 0 && (next[insertAt - 1] ?? "").trim() === "") {
    insertAt -= 1;
  }
  next.splice(insertAt, 0, assignment);
  return next;
}

function removeRootKey(rootLines: string[], key: string): string[] {
  return rootLines.filter((line) => {
    if (line.trim().startsWith("#")) {
      return true;
    }
    const match = KEY_VALUE_RE.exec(line);
    return !(match && match[1] === key);
  });
}

function renderTomlSections(
  rootLines: string[],
  sections: Array<{ header: string; lines: string[] }>,
): string {
  const trimmedRoot = trimTrailingBlankLines(rootLines);
  const blocks: string[] = [];
  if (trimmedRoot.length > 0) {
    blocks.push(trimmedRoot.join("\n"));
  }
  for (const section of sections) {
    const trimmed = trimTrailingBlankLines(section.lines);
    if (trimmed.length > 0) {
      blocks.push(trimmed.join("\n"));
    }
  }
  if (blocks.length === 0) {
    return "";
  }
  return `${blocks.join("\n\n")}\n`;
}

function trimTrailingBlankLines(lines: string[]): string[] {
  const copy = [...lines];
  while (copy.length > 0 && (copy[copy.length - 1] ?? "").trim() === "") {
    copy.pop();
  }
  return copy;
}

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}
