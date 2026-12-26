import {
  DEFAULT_PREFERENCES,
  type ClientFrame,
  type Council,
  type RpcMethod,
  type ShellSnapshot,
} from "@chorus/core";
import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { vi } from "vitest";

import { demoCouncilCall, demoCouncilPreferences } from "@/features/demo/demoCouncil";
import { createDemoData } from "@/features/demo/demoData";
import { PreferencesProvider } from "@/features/sync/PreferencesProvider";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

type Request = Extract<ClientFrame, { t: "req" }>;

/** A demo council in a given state, as the server would return it. */
export function councilFixture(id: "wal" | "wal-live", key: object = {}): Council {
  const result = demoCouncilCall("councils.get", { councilId: id }, key) as { council: Council };
  return result.council;
}

/**
 * The demo council after a second round that scored worse than the first, so that the chair
 * decided on round 1. `passed` is what the verifier said of that first round.
 */
export function earlierRoundFixture({ passed = false } = {}): Council {
  const council = councilFixture("wal");
  const [verdict] = council.verifications;
  const { decision } = council;
  if (verdict === undefined || decision === null) throw new Error("The demo council is undecided");
  const secondAnswers = council.answers.map((answer) => ({
    ...answer,
    round: 2,
    block: { ...answer.block, position: `Second draft of ${answer.label}` },
  }));
  const secondCritiques = council.critiques.map((critique) => ({
    ...critique,
    round: 2,
    block: { ...critique.block, ranking: [...critique.block.ranking].reverse() },
  }));
  return {
    ...council,
    round: 2,
    answers: [...council.answers, ...secondAnswers],
    critiques: [...council.critiques, ...secondCritiques],
    verifications: [
      { ...verdict, round: 1, block: { ...verdict.block, passed, score: 90 } },
      { ...verdict, round: 2, block: { ...verdict.block, passed: false, score: 40 } },
    ],
    decision: { ...decision, round: 1 },
  };
}

export function cancelledFixture(): Council {
  const key = {};
  demoCouncilCall("councils.cancel", { councilId: "wal-live" }, key);
  return councilFixture("wal-live", key);
}

/** Mounts `ui` against a scripted socket: the test answers each request itself. */
export async function mountCouncil(ui: ReactElement) {
  const fixture = rpcFixture();
  const answered = new Set<number>();
  render(
    <RpcProvider client={fixture.client}>
      <PreferencesProvider>
        <ToastProvider>{ui}</ToastProvider>
      </PreferencesProvider>
    </RpcProvider>,
  );
  await act(async () => {
    fixture.socket().open();
  });
  const requests = (method: RpcMethod) =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );

  const harness = {
    ...fixture,
    requests,
    /** The newest request for `method` that has not been answered yet. */
    pending(method: RpcMethod): Request {
      const found = requests(method).findLast((frame) => !answered.has(frame.id));
      if (found === undefined) throw new Error(`No pending ${method} request`);
      return found;
    },
    async respond(method: RpcMethod, result: unknown) {
      const request = harness.pending(method);
      answered.add(request.id);
      await act(async () => {
        fixture.socket().receive({ t: "res", id: request.id, ok: true, result });
      });
    },
    /** Sends the demo shell (providers and projects), or the one given, once something asked for it. */
    async feedShell(shell: ShellSnapshot = createDemoData().shell) {
      const sub = fixture.frames.findLast(
        (frame): frame is Extract<ClientFrame, { t: "sub" }> =>
          frame.t === "sub" && frame.topic.kind === "shell",
      );
      if (sub === undefined) throw new Error("Nothing has subscribed to the shell");
      await act(async () => {
        fixture.socket().receive({ t: "snap", sub: sub.id, seq: 1, data: shell });
        fixture.socket().receive({ t: "sync", sub: sub.id, seq: 1 });
      });
    },
    async fail(method: RpcMethod, code: string, message: string) {
      const request = harness.pending(method);
      answered.add(request.id);
      await act(async () => {
        fixture.socket().receive({ t: "err", id: request.id, error: { code, message } });
      });
    },
  };

  await act(async () => {
    const preferences = fixture.frames.findLast(
      (frame): frame is Request => frame.t === "req" && frame.method === "preferences.get",
    );
    if (preferences !== undefined) {
      answered.add(preferences.id);
      fixture.socket().receive({
        t: "res",
        id: preferences.id,
        ok: true,
        result: { ...DEFAULT_PREFERENCES, ...demoCouncilPreferences() },
      });
    }
  });
  return harness;
}

export function useQuietTimers() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
}
