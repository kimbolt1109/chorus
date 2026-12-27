import { EffortSchema, ProviderError, type Failure, type ModelInfo } from "@chorus/core";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";

import { claudeFailure, controlFailure, redactDiagnostic } from "./claudeFailure.js";
import {
  parseWireLine,
  wireObject,
  wireObjects,
  wireString,
  type WireObject,
} from "./claudeWire.js";

interface PendingControl {
  timer: NodeJS.Timeout;
  resolve: (value: unknown) => void;
  reject: (error: ProviderError) => void;
}

const CONTROL_TIMEOUT_MS = 25_000;

/** Claude uses request_id envelopes, which differ from the shared JSON-RPC dialects. */
export class ClaudeConnection {
  readonly closed: Promise<Failure>;
  private readonly pending = new Map<string, PendingControl>();
  private termination: Promise<CliExit> | undefined;
  private failure: Failure | undefined;

  constructor(
    private readonly process: CliProcess,
    private readonly deps: Pick<AdapterDeps, "newId" | "logger">,
    receive: (frame: WireObject) => void = () => {},
  ) {
    this.closed = this.read(receive);
  }

  send(frame: WireObject): void {
    if (this.failure !== undefined) throw new ProviderError(this.failure);
    try {
      this.process.write(JSON.stringify(frame));
    } catch {
      throw new ProviderError(
        claudeFailure("transport_error", "Could not write to Claude CLI.", { retryable: true }),
      );
    }
  }

  request(
    request: WireObject & { subtype: string },
    timeoutMs: number = CONTROL_TIMEOUT_MS,
  ): Promise<unknown> {
    const id = this.deps.newId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new ProviderError(
            claudeFailure(
              "transport_error",
              "Claude control request timed out: " + request.subtype,
              { retryable: true },
            ),
          ),
        );
      }, timeoutMs);
      this.pending.set(id, { timer, resolve, reject });
      try {
        this.send({ type: "control_request", request_id: id, request });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  terminate(graceMs?: number): Promise<CliExit> {
    this.termination ??= this.process.terminate(graceMs);
    return this.termination;
  }

  private async read(receive: (frame: WireObject) => void): Promise<Failure> {
    let reason = "Claude CLI exited";
    try {
      for await (const line of this.process.lines) {
        if (line.trim() === "") continue;
        const frame = parseWireLine(line);
        if (wireString(frame?.type) === undefined || frame === undefined) {
          this.deps.logger.debug("Skipping malformed Claude stdout frame");
          continue;
        }
        if (frame.type === "control_response") this.handleResponse(wireObject(frame.response));
        else receive(frame);
      }
    } catch {
      reason = "Could not read Claude CLI output";
    }
    try {
      const exit = await this.terminate();
      if (exit.code !== null) reason += " (code " + exit.code + ")";
      if (exit.signal !== null) reason += " (" + exit.signal + ")";
    } catch {
      reason += " while the process was stopping";
    }
    const stderr = redactDiagnostic(this.process.stderrTail()).trim().slice(-4000);
    const failure = claudeFailure(
      "transport_error",
      stderr === "" ? reason : reason + "\n" + stderr,
      { retryable: true },
    );
    this.failure = failure;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new ProviderError(failure));
    }
    this.pending.clear();
    return failure;
  }

  private handleResponse(response: WireObject | undefined): void {
    const id = wireString(response?.request_id);
    if (
      id === undefined ||
      response === undefined ||
      (response.subtype !== "error" && response.subtype !== "success")
    ) {
      this.deps.logger.debug("Skipping malformed Claude control response");
      return;
    }
    const pending = this.pending.get(id);
    if (pending === undefined) return; // The CLI can echo the host's answers to tool requests.
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (response.subtype === "error") pending.reject(controlFailure(response));
    else pending.resolve(response.response);
  }
}

export function readInitialization(value: unknown) {
  const init = wireObject(value);
  const models = wireObjects(init?.models).flatMap((raw) => {
    const id = wireString(raw.value);
    if (id === undefined) return [];
    const efforts = Array.isArray(raw.supportedEffortLevels)
      ? raw.supportedEffortLevels.flatMap((level: unknown) => {
          const effort = EffortSchema.safeParse(level);
          return effort.success ? [effort.data] : [];
        })
      : [];
    const resolvedModel = wireString(raw.resolvedModel);
    const info: ModelInfo = {
      id,
      label: wireString(raw.displayName) ?? id,
      efforts,
      quotaPool: null,
      ...(resolvedModel === undefined ? {} : { resolvedModel }),
    };
    return [info];
  });
  return {
    version: wireString(init?.claude_code_version),
    permissionMode: wireString(init?.current_permission_mode),
    sessionId: wireString(init?.session_id),
    models,
  };
}
