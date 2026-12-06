import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  AdapterEvent,
  OpenSessionOptions,
  PermissionMode,
  ProviderAdapter,
  ProviderProfile,
  ProviderSession,
  RequestDecision,
  TurnItem,
} from "@chorus/core";

import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import {
  createReplayAdapter,
  type ReplayAdapterOptions,
} from "@/infrastructure/providers/replay/replayAdapter.js";
import type { Logger } from "@/lib/logger.js";

export const NOW = "2026-12-06T12:00:00.000Z";

export const REPLAY_PROFILE: ProviderProfile = {
  id: "replay-test",
  kind: "replay",
  label: "Replay test",
  binaryPath: null,
  enabled: true,
  lean: false,
  maxConcurrentSessions: 2,
};

const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Deterministic deps; `spawn` throws, so any process launch by the replay provider fails the test. */
export function makeDeps(): AdapterDeps {
  let counter = 0;
  return {
    env: {},
    dataDir: "unused-by-replay",
    clock: () => NOW,
    newId: () => {
      counter += 1;
      return `id-${counter}`;
    },
    spawn: () => {
      throw new Error("the replay provider must never spawn a process");
    },
    logger: silentLogger,
  };
}

const tempDirs: string[] = [];

export function makeWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "chorus-replay-"));
  tempDirs.push(dir);
  return dir;
}

export function removeWorkspaces(): void {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** Single consumer of `session.events`: records every event and lets tests wait for conditions. */
export class EventTap {
  readonly events: AdapterEvent[] = [];
  readonly finished: Promise<void>;
  private readonly waiters = new Set<() => void>();

  constructor(source: AsyncIterable<AdapterEvent>, onEvent?: (event: AdapterEvent) => void) {
    this.finished = (async () => {
      for await (const event of source) {
        this.events.push(event);
        onEvent?.(event);
        this.wake();
      }
      this.wake();
    })();
  }

  terminals(): AdapterEvent[] {
    return this.events.filter((event) => event.type === "turn.terminal");
  }

  async waitUntil(check: () => boolean, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() >= deadline) {
        const tail = this.events
          .slice(-6)
          .map((event) => event.type)
          .join(", ");
        throw new Error(`timed out after ${timeoutMs} ms; last events: ${tail}`);
      }
      await this.nextChange(deadline - Date.now());
    }
  }

  async waitForEvent(predicate: (event: AdapterEvent) => boolean): Promise<AdapterEvent> {
    await this.waitUntil(() => this.events.some(predicate));
    const found = this.events.find(predicate);
    if (found === undefined) throw new Error("event disappeared after it was observed");
    return found;
  }

  async waitForTerminals(count: number): Promise<void> {
    await this.waitUntil(() => this.terminals().length >= count);
  }

  private nextChange(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, Math.max(0, timeoutMs));
      this.waiters.add(wake);
    });
  }

  private wake(): void {
    for (const waiter of [...this.waiters]) waiter();
  }
}

export type ApprovalPolicy = "allow" | "allow_always" | "reject";

/** Answers every approval with the policy and every question with its first choice. */
export class AutoResponder {
  readonly errors: unknown[] = [];
  private readonly policy: ApprovalPolicy;
  private session: ProviderSession | null = null;

  constructor(policy: ApprovalPolicy) {
    this.policy = policy;
  }

  attach(session: ProviderSession): void {
    this.session = session;
  }

  onEvent = (event: AdapterEvent): void => {
    if (event.type !== "request.opened" || this.session === null) return;
    const { request } = event;
    const decision: RequestDecision =
      request.kind === "approval"
        ? { type: "option", optionId: this.optionIdFor() }
        : {
            type: "answers",
            answers: Object.fromEntries(
              request.questions.map((question) => [question.id, question.choices[0] ?? ""]),
            ),
          };
    this.session.respond(request.id, decision).catch((error: unknown) => {
      this.errors.push(error);
    });
  };

  private optionIdFor(): string {
    if (this.policy === "allow") return "allow_once";
    if (this.policy === "allow_always") return "allow_always";
    return "reject_once";
  }
}

export interface HarnessOptions {
  mode?: PermissionMode;
  model?: string;
  cwd?: string;
  /** Approval policy for the auto-responder; omit to answer requests by hand. */
  policy?: ApprovalPolicy;
  adapter?: ReplayAdapterOptions;
  /** Open on this adapter instead of a fresh one, so sessions share what the adapter remembers. */
  using?: ProviderAdapter;
  /** Resume or fork a native session id issued by `using`. */
  resume?: NonNullable<OpenSessionOptions["resume"]>;
  /** Role prompt passed as systemPromptAppend, as team agents receive it. */
  systemPromptAppend?: string;
}

export interface Harness {
  session: ProviderSession;
  tap: EventTap;
  responder: AutoResponder | null;
  cwd: string;
}

/** A replay adapter with instant timing unless the test asks for real delays. */
export function makeAdapter(options: ReplayAdapterOptions = {}): ProviderAdapter {
  return createReplayAdapter(REPLAY_PROFILE, makeDeps(), { stepDelayMs: 0, ...options });
}

/** Opens a replay session with instant timing unless the test asks for real delays. */
export async function openHarness(options: HarnessOptions = {}): Promise<Harness> {
  const adapter = options.using ?? makeAdapter(options.adapter);
  const cwd = options.cwd ?? makeWorkspace();
  const responder = options.policy === undefined ? null : new AutoResponder(options.policy);
  const session = await adapter.open({
    cwd,
    model: { model: options.model ?? "replay-fast" },
    mode: options.mode ?? "auto",
    ...(options.resume === undefined ? {} : { resume: options.resume }),
    ...(options.systemPromptAppend === undefined
      ? {}
      : { systemPromptAppend: options.systemPromptAppend }),
  });
  responder?.attach(session);
  const tap = new EventTap(session.events, responder?.onEvent);
  return { session, tap, responder, cwd };
}

/** Closes the session and waits until the consumer has recorded every event it emitted. */
export async function closeAndDrain(harness: Harness): Promise<void> {
  await harness.session.close();
  await harness.tap.finished;
}

export function itemsOf(events: readonly AdapterEvent[]): TurnItem[] {
  return events.flatMap((event) => (event.type === "item.updated" ? [event.item] : []));
}

/** The last snapshot of every item id, in the order the items first appeared. */
export function latestItems(events: readonly AdapterEvent[]): TurnItem[] {
  const latest = new Map<string, TurnItem>();
  for (const item of itemsOf(events)) latest.set(item.id, item);
  return [...latest.values()];
}

export function typesOf(events: readonly AdapterEvent[]): Set<string> {
  return new Set(itemsOf(events).map((item) => item.type));
}

export function outputDeltas(events: readonly AdapterEvent[]): string[] {
  return events.flatMap((event) => (event.type === "output.delta" ? [event.text] : []));
}

export function requestsOpened(events: readonly AdapterEvent[]): AdapterEvent[] {
  return events.filter((event) => event.type === "request.opened");
}
