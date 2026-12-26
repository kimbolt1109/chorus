import { ValidationError } from "@chorus/core";

import type { Backend } from "./backendModel.js";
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

  let text = setRootKey(removeOwnProviders(original), "model", formatTomlString(profile.modelName));
  text = setRootKey(text, "model_provider", formatTomlString(providerKey));
  text = setRootKey(
    text,
    "model_context_window",
    profile.maxContextLength === null ? null : String(profile.maxContextLength),
  );
  text = appendBlock(text, [
    `[model_providers.${providerKey}]`,
    `name = ${formatTomlString(profile.name)}`,
    `base_url = ${formatTomlString(profile.baseUrl)}`,
    `experimental_bearer_token = ${formatTomlString(profile.authToken)}`,
    `wire_api = ${formatTomlString(profile.codexWireApi ?? "responses")}`,
  ]);

  return {
    content: checkedChange(original, text, {
      model: profile.modelName,
      model_provider: providerKey,
      model_context_window:
        profile.maxContextLength === null ? null : String(profile.maxContextLength),
    }),
    providerKey,
    capturedOfficialModel: alreadyInCustomMode ? undefined : existingModel,
  };
}

export function applyCodexOfficialAccount(
  rawToml: string | null,
  restoreModel: string | null | undefined,
): string {
  const original = rawToml ?? "";
  const model = restoreModel === undefined ? readRootString(original, "model") : restoreModel;
  let text = setRootKey(removeOwnProviders(original), "model_provider", null);
  text = setRootKey(text, "model_context_window", null);
  if (restoreModel !== undefined) {
    text = setRootKey(text, "model", restoreModel === null ? null : formatTomlString(restoreModel));
  }
  return checkedChange(original, text, {
    model,
    model_provider: null,
    model_context_window: null,
  });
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

/** A new root line goes right behind the last root pair, or on top when there is none. */
function insertRootLine(text: string, line: string): string {
  const eol = lineBreakOf(text);
  const at = rootPairs(text).at(-1)?.end ?? 0;
  const before = text.slice(0, at);
  const gap = before === "" || before.endsWith("\n") ? "" : eol;
  return `${before}${gap}${line}${eol}${text.slice(at)}`;
}

/** Cuts the provider tables Uriel or Switchboard wrote, up to the last key of each. */
function removeOwnProviders(text: string): string {
  const statements = readStatements(text);
  let kept = "";
  let copied = 0;
  let cutting = false;
  for (const statement of statements) {
    if (statement.kind === "header") cutting = isOwnProvider(statement.path);
    if (!cutting) continue;
    if (statement.kind === "header") {
      kept += text.slice(copied, statement.start).replace(/(^|\n)\r?\n$/, "$1");
    }
    copied = statement.end;
  }
  return kept + text.slice(copied);
}

function isOwnProvider(path: readonly string[]): boolean {
  return path[0] === "model_providers" && path[1]?.startsWith("switchboard_") === true;
}

function appendBlock(text: string, lines: string[]): string {
  const eol = lineBreakOf(text);
  const gap = text === "" ? "" : text.endsWith("\n") ? eol : eol + eol;
  return `${text}${gap}${lines.join(eol)}${eol}`;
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
    removeOwnProviders(text),
  ).trimEnd();
}

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}
