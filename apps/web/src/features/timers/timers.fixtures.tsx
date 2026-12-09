import type { ClientFrame, Timer, TimerTarget } from "@chorus/core";
import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

type Request = Extract<ClientFrame, { t: "req" }>;
type Handler = (params: unknown) => unknown;

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export function makeTimer(overrides: Partial<Timer> & Pick<Timer, "id">): Timer {
  const now = Date.now();
  return {
    message: "continue",
    targets: ["thread:t1"],
    trigger: { type: "in", delayMs: HOUR },
    state: "scheduled",
    fireAt: new Date(now + 25 * MINUTE).toISOString(),
    createdAt: new Date(now - 5 * MINUTE).toISOString(),
    deliveredAt: null,
    deliveries: [],
    error: null,
    ...overrides,
  };
}

export const TARGETS: TimerTarget[] = [
  {
    handle: "thread:t1",
    kind: "thread",
    title: "Fix rounding in ledger export",
    project: "uriel",
    detail: "uriel/fix-rounding",
    connected: true,
    isCurrent: false,
  },
  {
    handle: "chorus_terminal:a",
    kind: "chorus_terminal",
    title: "Terminal 1",
    project: "uriel",
    detail: "apps/server",
    connected: true,
    isCurrent: false,
  },
  {
    handle: "orca_terminal:b",
    kind: "orca_terminal",
    title: "feat/export",
    project: "Orca",
    detail: "Claude Code running",
    connected: true,
    isCurrent: false,
  },
];

/** The demo's shell snapshot: threads waiting on the owner, a plan to approve, three providers. */
export const SHELL = createDemoData().shell;

/**
 * Mounts a screen inside a real RPC client over a memory socket, and plays the server: every
 * request is answered by the handler for its method, and the shell topic gets `SHELL`.
 */
export async function mountWithServer(ui: ReactElement, handlers: Record<string, Handler>) {
  const fixture = rpcFixture();
  const answered = new Set<number>();
  const view = render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>{ui}</ToastProvider>
    </RpcProvider>,
  );

  async function serve() {
    await act(async () => {
      for (const frame of fixture.frames) {
        if (frame.t === "sub" && !answered.has(frame.id) && frame.topic.kind === "shell") {
          answered.add(frame.id);
          fixture.socket().receive({ t: "snap", sub: frame.id, seq: 1, data: SHELL });
          fixture.socket().receive({ t: "sync", sub: frame.id, seq: 1 });
        }
        if (frame.t !== "req" || answered.has(frame.id)) continue;
        answered.add(frame.id);
        const handler = handlers[frame.method];
        try {
          if (handler === undefined) throw new Error(`No handler for ${frame.method}`);
          fixture
            .socket()
            .receive({ t: "res", id: frame.id, ok: true, result: handler(frame.params) });
        } catch (error) {
          const message = error instanceof Error ? error.message : "failed";
          fixture
            .socket()
            .receive({ t: "err", id: frame.id, error: { code: "validation", message } });
        }
      }
    });
  }

  /** Answers requests until a round brings none new, so a click's follow-up reads are served too. */
  async function settle() {
    for (let round = 0; round < 6; round += 1) {
      const before = fixture.frames.length;
      await serve();
      await act(async () => {
        await Promise.resolve();
      });
      if (fixture.frames.length === before) return;
    }
  }

  await act(async () => {
    fixture.socket().open();
  });
  await settle();

  const requests = (method: string): Request[] =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );
  return { ...fixture, ...view, settle, requests };
}
