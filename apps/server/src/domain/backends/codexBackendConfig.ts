import { ValidationError } from "@chorus/core";

import type { Backend, WrittenBackend } from "./backendModel.js";
import { slugifyProviderId } from "./backendValidation.js";
import {
  TomlSyntaxError,
  readTomlStatements,
  unquoteToml,
  type TomlStatement,
} from "./tomlStatements.js";

const CONFIG_NAME = "~/.codex/config.toml";
const MANAGED_KEYS = ["model", "model_provider", "model_context_window"] as const;
type ManagedKey = (typeof MANAGED_KEYS)[number];
/** How the providers that Uriel and Switchboard write are named. */
const OWN_PROVIDER_PREFIX = "switchboard_";

export interface CodexPatchResult {
  content: string;
  providerKey: string;
  capturedOfficialModel: string | null | undefined;
  /** The managed root lines the backend replaces; undefined when it replaced another backend. */
  capturedOfficialLines: Record<string, string> | undefined;
  /** The tables of a Switchboard provider that was in use: the switch takes them out of the file. */
  capturedProviderTables: string | undefined;
}

export interface CodexRestore {
  /** The root lines saved before the switch; undefined when only the model was saved, if at all. */
  lines?: Record<string, string> | undefined;
  /** The tables of the provider those lines name, when the switch took them out. */
  providerTables?: string | undefined;
  /** The backend in use. Without it every managed value counts as written by the backend. */
  written?: WrittenBackend | null | undefined;
}

export interface CodexConfigInspection {
  model: string | null;
  modelProvider: string | null;
  modelContextWindow: number | null;
}

export function applyCodexCustomProvider(
  rawToml: string | null,
  profile: Backend,
  alreadyInCustomMode: boolean,
): CodexPatchResult {
  const original = rawToml ?? "";
  const providerKey = slugifyProviderId(profile.id);
  const inline = readStatements(original).find(
    (statement) => statement.kind === "pair" && statement.path.join(".") === "model_providers",
  );
  if (inline !== undefined) {
    const line = original.slice(0, inline.start).split("\n").length;
    throw refusal(`line ${line} sets all of model_providers in one value; write it as tables`);
  }
  const existingModel = readRootString(original, "model");

  const { kept, cut } = cutOwnProviders(original);
  let text = setRootKey(kept, "model", formatTomlString(profile.modelName));
  text = setRootKey(text, "model_provider", formatTomlString(providerKey));
  text = setRootKey(
    text,
    "model_context_window",
    profile.maxContextLength === null ? null : String(profile.maxContextLength),
  );
  const eol = lineBreakOf(text);
  text = appendTables(
    text,
    [
      `[model_providers.${providerKey}]`,
      `name = ${formatTomlString(profile.name)}`,
      `base_url = ${formatTomlString(profile.baseUrl)}`,
      `experimental_bearer_token = ${formatTomlString(profile.authToken)}`,
      `wire_api = ${formatTomlString(profile.codexWireApi ?? "responses")}${eol}`,
    ].join(eol),
  );

  return {
    content: checkedChange(original, text, {
      model: profile.modelName,
      model_provider: providerKey,
      model_context_window:
        profile.maxContextLength === null ? null : String(profile.maxContextLength),
    }),
    providerKey,
    capturedOfficialModel: alreadyInCustomMode ? undefined : existingModel,
    capturedOfficialLines: alreadyInCustomMode ? undefined : managedLines(original),
    capturedProviderTables: alreadyInCustomMode
      ? undefined
      : cut.get(readRootString(original, "model_provider") ?? ""),
  };
}

/**
 * Puts the saved values back while the file is still on the backend: a model picked since then was
 * picked for the backend. Once the file names another provider, that one stays, and only values the
 * backend wrote are replaced. The same goes for a value that was never saved.
 */
export function applyCodexOfficialAccount(
  rawToml: string | null,
  restoreModel: string | null | undefined,
  { lines, providerTables, written }: CodexRestore = {},
): string {
  const original = rawToml ?? "";
  const onBackend = isCodexOnBackend(original, written);
  let text = cutOwnProviders(original).kept;
  if (onBackend && providerTables !== undefined) text = appendTables(text, providerTables);
  const wanted: Record<ManagedKey, string | null> = {
    model: readRootString(text, "model"),
    model_provider: readRootString(text, "model_provider"),
    model_context_window: readRootString(text, "model_context_window"),
  };
  for (const key of MANAGED_KEYS) {
    const isSaved = lines !== undefined || (key === "model" && restoreModel !== undefined);
    if (!(onBackend && isSaved) && !isWrittenValue(key, wanted[key], written)) continue;
    const line = lines?.[key];
    if (line !== undefined && !(key === "model_provider" && namesLostProvider(text, line))) {
      text = setRootLine(text, key, line);
      wanted[key] = readRootString(line, key);
      continue;
    }
    const model = key === "model" && lines === undefined ? (restoreModel ?? null) : null;
    text = setRootKey(text, key, model === null ? null : formatTomlString(model));
    wanted[key] = model;
  }
  return checkedChange(original, text, wanted);
}

/** False once the file names a provider that is not a backend's, so another setup is in use. */
export function isCodexOnBackend(
  rawToml: string | null,
  written: WrittenBackend | null | undefined,
): boolean {
  if (written == null) return true;
  const provider = readRootString(rawToml ?? "", "model_provider");
  return provider === null || provider.startsWith(OWN_PROVIDER_PREFIX);
}

/** True when the value is as the backend left it: what it wrote, or missing if it wrote none. */
function isWrittenValue(
  key: ManagedKey,
  value: string | null,
  written: WrittenBackend | null | undefined,
): boolean {
  switch (key) {
    case "model":
      return written != null && value === written.modelName;
    case "model_provider":
      return value?.startsWith(OWN_PROVIDER_PREFIX) === true;
    case "model_context_window":
      if (written == null) return true;
      return value === (written.maxContextLength?.toString() ?? null);
  }
}

export function inspectCodexConfig(rawToml: string | null): CodexConfigInspection {
  try {
    const text = rawToml ?? "";
    const window = Number(readRootString(text, "model_context_window")?.replace(/_/g, "") ?? NaN);
    return {
      model: readRootString(text, "model"),
      modelProvider: readRootString(text, "model_provider"),
      modelContextWindow: Number.isInteger(window) && window > 0 ? window : null,
    };
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    return { model: null, modelProvider: null, modelContextWindow: null };
  }
}

function readStatements(text: string): TomlStatement[] {
  try {
    return readTomlStatements(text);
  } catch (error) {
    if (error instanceof TomlSyntaxError) throw refusal(error.message);
    throw error;
  }
}

function refusal(reason: string): ValidationError {
  return new ValidationError(`${CONFIG_NAME} was not changed: ${reason}`);
}

/** The pairs before the first header: the only place where Codex reads the model it uses. */
function rootPairs(text: string): TomlStatement[] {
  const statements = readStatements(text);
  const firstHeader = statements.findIndex((statement) => statement.kind === "header");
  return firstHeader === -1 ? statements : statements.slice(0, firstHeader);
}

function findRootKey(text: string, key: ManagedKey): TomlStatement | undefined {
  return rootPairs(text).find((pair) => pair.path.length === 1 && pair.path[0] === key);
}

function readRootString(text: string, key: ManagedKey): string | null {
  const pair = findRootKey(text, key);
  return pair === undefined ? null : unquoteToml(text.slice(pair.valueStart, pair.valueEnd));
}

/** Sets a root key to `value` as TOML text, or removes it for null. Nothing else moves. */
function setRootKey(text: string, key: ManagedKey, value: string | null): string {
  const pair = findRootKey(text, key);
  if (pair !== undefined) {
    return value === null
      ? text.slice(0, pair.start) + text.slice(pair.end)
      : text.slice(0, pair.valueStart) + value + text.slice(pair.valueEnd);
  }
  return value === null ? text : insertRootLine(text, `${key} = ${value}`);
}

/** Puts a whole root line in the place of the key's line. */
function setRootLine(text: string, key: ManagedKey, line: string): string {
  const pair = findRootKey(text, key);
  if (pair === undefined) return insertRootLine(text, line);
  return `${text.slice(0, pair.start)}${line}${lineBreakOf(text)}${text.slice(pair.end)}`;
}

function managedLines(text: string): Record<string, string> {
  const lines: Record<string, string> = {};
  for (const key of MANAGED_KEYS) {
    const pair = findRootKey(text, key);
    if (pair !== undefined) lines[key] = text.slice(pair.start, pair.end).trimEnd();
  }
  return lines;
}

/** A new root line goes right behind the last root pair, or on top when there is none. */
function insertRootLine(text: string, line: string): string {
  const eol = lineBreakOf(text);
  const at = rootPairs(text).at(-1)?.end ?? 0;
  const before = text.slice(0, at);
  const gap = before === "" || before.endsWith("\n") ? "" : eol;
  return `${before}${gap}${line}${eol}${text.slice(at)}`;
}

/**
 * Cuts the provider tables Uriel or Switchboard wrote, up to the last key of each. `cut` holds the
 * text of each provider's tables by its name.
 */
function cutOwnProviders(text: string): { kept: string; cut: Map<string, string> } {
  const cut = new Map<string, string>();
  let kept = "";
  let copied = 0;
  let provider: string | null = null;
  for (const statement of readStatements(text)) {
    if (statement.kind === "header") provider = ownProviderOf(statement.path);
    if (provider === null) continue;
    if (statement.kind === "header") {
      kept += text.slice(copied, statement.start).replace(/(^|\n)\r?\n$/, "$1");
      const before = cut.get(provider);
      cut.set(provider, before === undefined ? "" : `${before}${lineBreakOf(text)}`);
      copied = statement.start;
    }
    cut.set(provider, `${cut.get(provider) ?? ""}${text.slice(copied, statement.end)}`);
    copied = statement.end;
  }
  return { kept: kept + text.slice(copied), cut };
}

function ownProviderOf(path: readonly string[]): string | null {
  const name = path[0] === "model_providers" ? path[1] : undefined;
  return name?.startsWith(OWN_PROVIDER_PREFIX) === true ? name : null;
}

/** Codex does not start with a provider it finds nothing about, so such a line stays out. */
function namesLostProvider(text: string, line: string): boolean {
  const name = readRootString(line, "model_provider");
  if (name?.startsWith(OWN_PROVIDER_PREFIX) !== true) return false;
  let table: string[] = [];
  return !readStatements(text).some((statement) => {
    if (statement.kind === "header") table = statement.path;
    const path = statement.kind === "header" ? table : [...table, ...statement.path];
    return path[0] === "model_providers" && path[1] === name;
  });
}

function appendTables(text: string, tables: string): string {
  const eol = lineBreakOf(text);
  const gap = text === "" ? "" : text.endsWith("\n") ? eol : eol + eol;
  return `${text}${gap}${tables}`;
}

function lineBreakOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** Reads the new text again: the root keys must be the wanted ones and the rest word for word. */
function checkedChange(
  original: string,
  changed: string,
  wanted: Record<ManagedKey, string | null>,
): string {
  const asWanted = MANAGED_KEYS.every((key) => readRootString(changed, key) === wanted[key]);
  if (!asWanted || unmanagedText(original) !== unmanagedText(changed)) {
    throw refusal("the model could not be set without touching other settings");
  }
  return changed;
}

function unmanagedText(text: string): string {
  return MANAGED_KEYS.reduce(
    (rest, key) => setRootKey(rest, key, null),
    cutOwnProviders(text).kept,
  ).trimEnd();
}

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}
