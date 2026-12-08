import { ValidationError } from "@chorus/core";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";

import type { Backend } from "./backendModel.js";
import { slugifyProviderId } from "./backendValidation.js";

const FORMAT_OPTIONS = { insertSpaces: true, tabSize: 2, eol: "\n" } as const;
const DEFAULT_OPENCODE_CONTEXT = 128000;
const DEFAULT_OPENCODE_OUTPUT = 16384;

export interface OpenCodePatchResult {
  content: string;
  providerKey: string;
  capturedOfficialModel: string | null | undefined;
}

export interface OpenCodeConfigInspection {
  model: string | null;
  switchboardProviders: string[];
}

export function applyOpenCodeCustomProvider(
  rawJsonc: string | null,
  profile: Backend,
  alreadyInCustomMode: boolean,
): OpenCodePatchResult {
  const baseText =
    rawJsonc !== null && rawJsonc.trim().length > 0
      ? rawJsonc
      : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';

  const parsed = parseJsoncObject(baseText);
  const existingModel = typeof parsed.model === "string" ? parsed.model : null;
  const capturedOfficialModel = alreadyInCustomMode ? undefined : existingModel;
  const providerKey = slugifyProviderId(profile.id);

  let text = baseText;

  // Clean up previous Switchboard-managed providers so OpenCode's model picker stays uncluttered
  const existingProviders = isPlainRecord(parsed.providers) ? Object.keys(parsed.providers) : [];
  for (const key of existingProviders) {
    if (key.startsWith("switchboard_") && key !== providerKey) {
      text = patchPath(text, ["providers", key], undefined);
    }
  }

  const pkg =
    profile.openCodeProtocol === "anthropic"
      ? "@opencode/ai/providers/anthropic"
      : "@opencode/ai/providers/openai-compatible";

  const contextLimit = profile.maxContextLength ?? DEFAULT_OPENCODE_CONTEXT;
  const outputLimit = Math.min(
    DEFAULT_OPENCODE_OUTPUT,
    Math.max(4096, Math.floor(contextLimit / 4)),
  );

  const providerConfig = {
    name: profile.name,
    package: pkg,
    settings: {
      baseURL: profile.baseUrl,
      apiKey: profile.authToken,
    },
    models: {
      [profile.modelName]: {
        name: profile.modelName,
        capabilities: {
          tools: true,
          input: ["text", "image"],
          output: ["text"],
        },
        limit: {
          context: contextLimit,
          output: outputLimit,
        },
      },
    },
  };

  text = patchPath(text, ["providers", providerKey], providerConfig);
  text = patchPath(text, ["model"], `${providerKey}/${profile.modelName}`);

  return {
    content: ensureTrailingNewline(text),
    providerKey,
    capturedOfficialModel,
  };
}

export function applyOpenCodeOfficialAccount(
  rawJsonc: string | null,
  restoreModel: string | null | undefined,
): string {
  const baseText =
    rawJsonc !== null && rawJsonc.trim().length > 0
      ? rawJsonc
      : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  const parsed = parseJsoncObject(baseText);
  let text = baseText;

  const existingProviders = isPlainRecord(parsed.providers) ? Object.keys(parsed.providers) : [];
  for (const key of existingProviders) {
    if (key.startsWith("switchboard_")) {
      text = patchPath(text, ["providers", key], undefined);
    }
  }

  if (restoreModel !== undefined) {
    text = patchPath(text, ["model"], restoreModel === null ? undefined : restoreModel);
  }

  return ensureTrailingNewline(text);
}

export function inspectOpenCodeConfig(rawJsonc: string | null): OpenCodeConfigInspection {
  if (rawJsonc === null || rawJsonc.trim().length === 0) {
    return { model: null, switchboardProviders: [] };
  }
  try {
    const parsed = parseJsoncObject(rawJsonc);
    const model = typeof parsed.model === "string" ? parsed.model : null;
    const providers = isPlainRecord(parsed.providers) ? Object.keys(parsed.providers) : [];
    return {
      model,
      switchboardProviders: providers.filter((key) => key.startsWith("switchboard_")),
    };
  } catch {
    return { model: null, switchboardProviders: [] };
  }
}

function patchPath(text: string, path: (string | number)[], value: unknown): string {
  const edits = modify(text, path, value, { formattingOptions: FORMAT_OPTIONS });
  return applyEdits(text, edits);
}

function parseJsoncObject(rawJsonc: string): Record<string, unknown> {
  const errors: ParseError[] = [];
  const parsed: unknown = parse(rawJsonc, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  if (errors.length > 0 && parsed === undefined) {
    throw new ValidationError("Could not parse OpenCode opencode.jsonc");
  }
  if (!isPlainRecord(parsed)) {
    throw new ValidationError("OpenCode opencode.jsonc root must be a JSON object");
  }
  return parsed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}
