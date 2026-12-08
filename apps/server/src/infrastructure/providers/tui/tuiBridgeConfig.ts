import { stripVTControlCharacters } from "node:util";

import {
  ProviderError,
  type Failure,
  type OpenSessionOptions,
  type ProviderCapabilities,
} from "@chorus/core";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { failureText, redactedTail } from "@/infrastructure/providers/acp/redact.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

const STDERR_TAIL_MAX = 1_500;

export type TuiPromptDelivery = "auto" | "stdin" | "arg";

export interface TuiBridgeOptions {
  /**
   * How turn prompts reach the CLI/TUI:
   * - "auto" (default): uses CLI arg mode if `tuiCommand` contains `{prompt}` / `{{prompt}}`,
   *   otherwise streams prompts over stdin.
   * - "stdin": writes each prompt line to the persistent child process stdin.
   * - "arg": spawns per turn with prompt injected via placeholder, `promptFlag`, or trailing arg.
   */
  promptDelivery?: TuiPromptDelivery;
  /** Flag inserted before the prompt in "arg" mode when `{prompt}` placeholder is absent. */
  promptFlag?: string;
  /** Flag inserted before the selected model when `{model}` placeholder is absent. */
  modelFlag?: string;
  /** Optional sentinel line marking end-of-turn in persistent stdin mode. */
  turnEndMarker?: string;
  /** Quiet settle window (ms) after stdout stops in persistent stdin mode without `turnEndMarker`. */
  idleSettleMs?: number;
}

export interface TuiSessionConfig {
  profileId: string;
  command: string;
  baseArgs: readonly string[];
  delivery: "stdin" | "arg";
  capabilities: ProviderCapabilities;
  options: OpenSessionOptions;
  bridgeOptions: TuiBridgeOptions;
  deps: AdapterDeps;
}

/** Strips VT/ANSI control sequences (including BEL-terminated OSC) and progress CR overwrites. */
export function cleanTuiOutput(raw: string): string {
  const withoutAnsi = stripVTControlCharacters(stripOscBel(raw)).replace(/\r+$/, "");
  if (!withoutAnsi.includes("\r")) return withoutAnsi;
  const parts = withoutAnsi.split("\r").filter((part) => part !== "");
  return parts.at(-1) ?? "";
}

function stripOscBel(text: string): string {
  let out = "";
  let cursor = 0;
  for (
    let start = text.indexOf("\u001b]", cursor);
    start >= 0;
    start = text.indexOf("\u001b]", cursor)
  ) {
    const bel = text.indexOf("\u0007", start + 2);
    if (bel < 0) break;
    out += text.slice(cursor, start);
    cursor = bel + 1;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

/** Substitutes `{prompt}` / `{model}` placeholders or appends prompt/model flags. */
export function buildTuiArgs(
  baseArgs: readonly string[],
  model: string,
  prompt: string | undefined,
  bridge: TuiBridgeOptions,
  delivery: "stdin" | "arg",
): string[] {
  let replacedPrompt = false;
  let replacedModel = false;
  const args = baseArgs.map((arg) => {
    let next = arg;
    if (next.includes("{{model}}") || next.includes("{model}")) {
      replacedModel = true;
      next = next.replaceAll("{{model}}", model).replaceAll("{model}", model);
    }
    if (delivery === "arg" && prompt !== undefined) {
      if (next.includes("{{prompt}}") || next.includes("{prompt}")) {
        replacedPrompt = true;
        next = next.replaceAll("{{prompt}}", prompt).replaceAll("{prompt}", prompt);
      }
    }
    return next;
  });

  if (bridge.modelFlag !== undefined && !replacedModel) {
    args.push(bridge.modelFlag, model);
  }
  if (delivery === "arg" && prompt !== undefined && !replacedPrompt) {
    if (bridge.promptFlag !== undefined) args.push(bridge.promptFlag, prompt);
    else args.push(prompt);
  }
  return args;
}

export function transportError(message: string): ProviderError {
  return new ProviderError({ class: "transport_error", message, retryable: false });
}

export function processFailure(
  proc: CliProcess,
  readError: string | null,
  exit: CliExit | null,
): Failure {
  const tail = redactedTail(proc.stderrTail(), STDERR_TAIL_MAX);
  const reason =
    readError ??
    (exit?.code !== null && exit?.code !== undefined
      ? `TUI bridge process exited with code ${exit.code}`
      : `TUI bridge process terminated (${exit?.signal ?? "unknown"})`);
  return {
    class: "transport_error",
    message: failureText(tail === "" ? reason : `${reason}: ${tail}`),
    retryable: true,
  };
}
