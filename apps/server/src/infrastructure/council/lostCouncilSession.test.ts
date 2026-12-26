import {
  ProviderError,
  type AdapterEvent,
  type Failure,
  type OpenSessionOptions,
  type ProviderAdapter,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import { CouncilService } from "@/domain/council/councilService.js";
import { createReplayAdapter } from "@/infrastructure/providers/replay/replayAdapter.js";

import { depsStub } from "@tests/support/adapterDepsStub.js";

import { ProviderCouncilTurnRunner } from "./providerCouncilTurnRunner.js";

const LOST: Failure = {
  class: "validation_error",
  code: "resume_target_not_found",
  message: "No conversation found",
  retryable: false,
};

const fenced = (tag: string, value: unknown) => `\`\`\`${tag}\n${JSON.stringify(value)}\n\`\`\``;
const ANSWER = fenced("uriel-answer", { position: "Yes", confidence: "high" });
const DECISION = fenced("uriel-decision", {
  recommendation: "Yes",
  agreement: "unanimous",
  confidence: "high",
});

/** The replay adapter, on which every session opened so far can be made to disappear. */
function forgetfulAdapter(reportsLossOn: "opening" | "the first message") {
  const opened: OpenSessionOptions[] = [];
  const state = { forgot: false };
  const inner = createReplayAdapter(
    {
      id: "replay",
      kind: "replay",
      label: "Replay",
      binaryPath: null,
      enabled: true,
      lean: false,
      maxConcurrentSessions: 2,
    },
    depsStub(),
    {
      stepDelayMs: 0,
      scenarios: [
        {
          id: "chair",
          title: "Chair",
          match: "uriel-decision",
          steps: [{ type: "text", text: DECISION }],
        },
        {
          id: "voice",
          title: "Voice",
          match: "uriel-answer",
          steps: [{ type: "text", text: ANSWER }],
        },
      ],
    },
  );
  const adapter: ProviderAdapter = {
    ...inner,
    async open(options) {
      opened.push(options);
      const lost = state.forgot && options.resume !== undefined;
      if (lost && reportsLossOn === "opening") throw new ProviderError(LOST);
      const session = await inner.open(options);
      if (!lost) return session;
      const failed: AdapterEvent = {
        type: "turn.terminal",
        status: "failed",
        failure: LOST,
        sessionReusable: false,
      };
      return Object.assign(Object.create(session) as typeof session, {
        events: (async function* () {
          yield failed;
        })(),
        startTurn: () => Promise.resolve(),
        close: () => session.close(),
      });
    },
  };
  return { adapter, opened, state };
}

describe("a council follow-up when the CLI dropped its sessions", () => {
  it.each(["opening", "the first message"] as const)(
    "is decided on new sessions when the loss is reported on %s",
    async (moment) => {
      const { adapter, opened, state } = forgetfulAdapter(moment);
      const service = new CouncilService({
        turnRunner: new ProviderCouncilTurnRunner({
          providers: { getAdapter: () => adapter },
          resolveCwd: () => process.cwd(),
        }),
      });
      const model = { profileId: "replay", model: "replay-fast" };
      const { council } = await service.run({
        question: "Which store?",
        format: "quick_poll",
        voices: [{ model }, { model }],
      });
      expect(council.status).toBe("decided");
      state.forgot = true;
      opened.length = 0;

      const next = await service.followUp(council.id, "And for backups?");

      expect(next).toMatchObject({ status: "decided", error: null });
      expect(opened.map((options) => options.resume !== undefined).sort()).toEqual([
        false,
        false,
        false,
        true,
        true,
        true,
      ]);
      const before = council.seats.map((seat) => seat.threadId);
      for (const seat of next.seats) expect(before).not.toContain(seat.threadId);
    },
  );
});
