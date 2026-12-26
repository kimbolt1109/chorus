import {
  ConflictError,
  NotFoundError,
  reduceCouncil,
  ValidationError,
  type CouncilEvent,
  type Group,
  type ModelRef,
} from "@chorus/core";
import { describe, expect, it } from "vitest";

import type {
  CouncilEventSink,
  CouncilModelResolver,
  CouncilTurnRequest,
  CouncilTurnResult,
  CouncilTurnRunner,
} from "@/domain/council/councilPorts.js";
import { CouncilService, InMemoryCouncilStore } from "@/domain/council/councilService.js";

const VOICE_CLAUDE: ModelRef = { profileId: "claude-prod", model: "claude-opus-5-5" };
const VOICE_CODEX: ModelRef = { profileId: "codex-prod", model: "gpt-6.2-sol" };
const VOICE_GEMINI: ModelRef = { profileId: "agy-prod", model: "gemini-4-hydrogen" };
const CHAIR_MODEL: ModelRef = { profileId: "chair-provider", model: "claude-chair-model" };
const THINKER_MODEL: ModelRef = { profileId: "thinker-provider", model: "thinker-alpha" };
const VERIFIER_MODEL: ModelRef = { profileId: "verifier-provider", model: "verifier-omega" };

function answerBlock(position: string, confidence: "low" | "medium" | "high" = "high"): string {
  return [
    `Reasoning for ${position}.`,
    "```uriel-answer",
    JSON.stringify({ position, confidence, keyPoints: [`Point for ${position}`] }),
    "```",
  ].join("\n");
}

function critiqueBlock(
  ranking: string[],
  changedPosition = false,
  revisedPosition: string | null = null,
): string {
  return [
    "Peer critique notes.",
    "```uriel-critique",
    JSON.stringify({
      ranking,
      notes: ranking.map((label) => ({
        label,
        strongest: `Strong reasoning in ${label}`,
        problems: [],
      })),
      changedPosition,
      revisedPosition,
    }),
    "```",
  ].join("\n");
}

function planBlock(): string {
  return [
    "Decomposition plan.",
    "```uriel-plan",
    JSON.stringify({
      summary: "Break the caching design into eviction, persistence, and failure safety.",
      subproblems: ["Eviction policy", "Crash recovery"],
      acceptanceChecks: ["Handles restart without data loss", "Bounded memory usage"],
      suggestedLenses: ["Systems reliability", "Simplicity & latency", "Operational cost"],
    }),
    "```",
  ].join("\n");
}

function verificationBlock(input: {
  passed: boolean;
  winningLabel: string | null;
  score: number;
  requiredFixes?: string[];
}): string {
  return [
    "Verification review.",
    "```uriel-verification",
    JSON.stringify({
      passed: input.passed,
      winningLabel: input.winningLabel,
      score: input.score,
      checks: ["Handles restart without data loss", "Bounded memory usage"].map((check) => ({
        check,
        met: input.passed,
        evidence: input.passed ? "WAL checkpoint verified" : "Missing WAL sync details",
      })),
      requiredFixes: input.requiredFixes ?? [],
    }),
    "```",
  ].join("\n");
}

function decisionBlock(
  recommendation: string,
  agreement: "unanimous" | "majority" | "split" = "majority",
): string {
  return [
    `Final recommendation: ${recommendation}`,
    "```uriel-decision",
    JSON.stringify({
      recommendation,
      reasons: ["Backed by peer verification", "Clear operational trade-offs"],
      agreement,
      dissent: [{ label: "C", point: "Higher initial setup complexity" }],
      confidence: "high",
      openQuestions: [],
      nextSteps: ["Implement WAL mode with checkpointing"],
    }),
    "```",
  ].join("\n");
}

function makeHarness(
  handler: (
    req: CouncilTurnRequest,
    callIndex: number,
  ) => Promise<CouncilTurnResult> | CouncilTurnResult,
  resolver?: CouncilModelResolver,
): {
  service: CouncilService;
  store: InMemoryCouncilStore;
  calls: CouncilTurnRequest[];
  sinkEvents: Array<{ councilId: string; event: CouncilEvent }>;
} {
  const calls: CouncilTurnRequest[] = [];
  const sinkEvents: Array<{ councilId: string; event: CouncilEvent }> = [];
  const store = new InMemoryCouncilStore();
  let seq = 0;

  const turnRunner: CouncilTurnRunner = {
    async runTurn(request) {
      calls.push(request);
      seq += 1;
      return await handler(request, seq);
    },
  };

  const eventSink: CouncilEventSink = {
    emit(councilId, event) {
      sinkEvents.push({ councilId, event });
    },
  };

  let idCounter = 0;
  let timeMs = Date.parse("2026-12-09T00:00:00.000Z");
  const service = new CouncilService({
    turnRunner,
    store,
    eventSink,
    modelResolver: resolver,
    clock: () => {
      timeMs += 1000;
      return new Date(timeMs).toISOString();
    },
    idGenerator: () => {
      idCounter += 1;
      return `council-${idCounter}`;
    },
  });

  return { service, store, calls, sinkEvents };
}

describe("CouncilService", () => {
  it("runs quick_poll with parallel answers followed directly by chair synthesis", async () => {
    const { service, store, calls } = makeHarness((req) => {
      if (req.role === "voice") {
        return {
          rawText: answerBlock(`Stance from ${req.seatId}`),
          inputTokens: 100,
          outputTokens: 50,
          threadId: `th-${req.seatId}`,
        };
      }
      return {
        rawText: decisionBlock("Use SQLite WAL mode", "unanimous"),
        inputTokens: 120,
        outputTokens: 80,
        threadId: "th-chair",
      };
    });

    const result = await service.run({
      question: "Should we enable SQLite WAL?",
      projectId: "proj-1",
      format: "quick_poll",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }],
      chair: CHAIR_MODEL,
    });

    expect(result.council.status).toBe("decided");
    expect(result.council.format).toBe("quick_poll");
    expect(result.council.answers).toHaveLength(2);
    expect(result.council.critiques).toHaveLength(0);
    expect(result.council.decision?.block.recommendation).toBe("Use SQLite WAL mode");
    expect(result.council.decision?.fallbackChair).toBe(false);
    expect(result.usage).toEqual({ inputTokens: 320, outputTokens: 180, totalTokens: 500 });
    expect(calls).toHaveLength(3);
    expect(reduceCouncil(store.listEvents(result.council.id))).toEqual(result.council);
  });

  it("runs council format and ensures cross-check prompts contain ZERO model or provider names", async () => {
    const crossCheckPrompts: string[] = [];
    const { service, store } = makeHarness((req) => {
      if (
        req.role === "voice" &&
        (req.prompt.includes("anonymous peer cross-check") || req.prompt.includes("uriel-critique"))
      ) {
        crossCheckPrompts.push(req.prompt);
        if (req.seatId === "seat-voice-a") {
          return {
            rawText: critiqueBlock(["B", "C"]),
            inputTokens: 40,
            outputTokens: 20,
            threadId: req.threadId ?? "th-a",
          };
        }
        if (req.seatId === "seat-voice-b") {
          return {
            rawText: critiqueBlock(["C", "A"]),
            inputTokens: 40,
            outputTokens: 20,
            threadId: req.threadId ?? "th-b",
          };
        }
        return {
          rawText: critiqueBlock(["B", "A"]),
          inputTokens: 40,
          outputTokens: 20,
          threadId: req.threadId ?? "th-c",
        };
      }
      if (req.role === "voice") {
        return {
          rawText: answerBlock(`Proposal by ${req.seatId}`),
          inputTokens: 60,
          outputTokens: 30,
          threadId: `th-${req.seatId}`,
        };
      }
      return {
        rawText: decisionBlock("Adopt B's caching proposal"),
        inputTokens: 90,
        outputTokens: 45,
        threadId: "th-chair",
      };
    });

    const result = await service.run({
      question: "Best in-process caching strategy?",
      format: "council",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }, { model: VOICE_GEMINI }],
      chair: CHAIR_MODEL,
    });

    expect(result.council.status).toBe("decided");
    expect(result.council.answers).toHaveLength(3);
    expect(result.council.critiques).toHaveLength(3);
    expect(crossCheckPrompts).toHaveLength(3);

    const leakedTokens = [
      "claude",
      "codex",
      "gemini",
      "agy",
      "opus",
      "gpt-",
      "hydrogen",
      "claude-prod",
      "codex-prod",
      "agy-prod",
      "chair-provider",
    ];
    for (const prompt of crossCheckPrompts) {
      const lower = prompt.toLowerCase();
      for (const token of leakedTokens) {
        expect(lower).not.toContain(token);
      }
    }
    expect(reduceCouncil(store.listEvents(result.council.id))).toEqual(result.council);
  });

  it("runs debate format with 2 opposing-lens voices across 2 rounds before chair decides", async () => {
    const promptsBySeat: Record<string, string[]> = {};
    const { service, store } = makeHarness((req) => {
      if (req.role === "voice") {
        const list = promptsBySeat[req.seatId] ?? [];
        list.push(req.prompt);
        promptsBySeat[req.seatId] = list;
        const round = list.length;
        return {
          rawText: answerBlock(`${req.seatId} round ${round} argument`),
          inputTokens: 50,
          outputTokens: 25,
          threadId: `th-${req.seatId}`,
        };
      }
      return {
        rawText: decisionBlock("Hybrid staged rollout", "split"),
        inputTokens: 80,
        outputTokens: 40,
        threadId: "th-chair",
      };
    });

    const result = await service.run({
      question: "Monolith vs microservices for v2?",
      format: "debate",
      voices: [
        { model: VOICE_CLAUDE, lens: "Modular monolith advocate" },
        { model: VOICE_CODEX, lens: "Service extraction advocate" },
        { model: VOICE_GEMINI, lens: "Should be ignored in 2-voice debate" },
      ],
      chair: CHAIR_MODEL,
    });

    expect(result.council.status).toBe("decided");
    expect(result.council.round).toBe(2);
    expect(result.council.seats.filter((s) => s.role === "voice")).toHaveLength(2);
    expect(result.council.answers).toHaveLength(4);
    expect(promptsBySeat["seat-voice-a"]).toHaveLength(2);
    expect(promptsBySeat["seat-voice-b"]).toHaveLength(2);
    expect(promptsBySeat["seat-voice-a"]?.[0]).toContain("Modular monolith advocate");
    expect(promptsBySeat["seat-voice-b"]?.[0]).toContain("Service extraction advocate");
    expect(promptsBySeat["seat-voice-a"]?.[1]).toContain("Round 1 Debate Positions");
    expect(promptsBySeat["seat-voice-b"]?.[1]).toContain("Voice A");
    expect(reduceCouncil(store.listEvents(result.council.id))).toEqual(result.council);
  });

  it("runs fugu multi-round verification loop when round 1 fails verification, refines, passes round 2, then chair decides", async () => {
    let verifierRound = 0;
    const voiceRefinementPrompts: string[] = [];
    const chairPrompts: string[] = [];

    const { service, store } = makeHarness((req) => {
      if (req.role === "thinker") {
        return {
          rawText: planBlock(),
          inputTokens: 70,
          outputTokens: 40,
          threadId: "th-thinker",
        };
      }
      if (
        req.role === "voice" &&
        (req.prompt.includes("anonymous peer cross-check") || req.prompt.includes("uriel-critique"))
      ) {
        const other = req.seatId === "seat-voice-a" ? ["B"] : ["A"];
        return {
          rawText: critiqueBlock(other),
          inputTokens: 30,
          outputTokens: 15,
          threadId: req.threadId ?? `th-${req.seatId}`,
        };
      }
      if (req.role === "voice") {
        if (req.prompt.includes("Verifier Findings to Fix")) {
          voiceRefinementPrompts.push(req.prompt);
          return {
            rawText: answerBlock(`Refined WAL + checkpoint solution from ${req.seatId}`),
            inputTokens: 60,
            outputTokens: 35,
            threadId: req.threadId ?? `th-${req.seatId}`,
          };
        }
        return {
          rawText: answerBlock(`Initial draft from ${req.seatId}`),
          inputTokens: 50,
          outputTokens: 30,
          threadId: `th-${req.seatId}`,
        };
      }
      if (req.role === "verifier") {
        verifierRound += 1;
        if (verifierRound === 1) {
          return {
            rawText: verificationBlock({
              passed: false,
              winningLabel: "A",
              score: 58,
              requiredFixes: ["Specify WAL checkpoint cadence on idle", "Bound memory cache size"],
            }),
            inputTokens: 60,
            outputTokens: 30,
            threadId: "th-verifier",
          };
        }
        return {
          rawText: verificationBlock({
            passed: true,
            winningLabel: "A",
            score: 94,
            requiredFixes: [],
          }),
          inputTokens: 65,
          outputTokens: 30,
          threadId: "th-verifier",
        };
      }
      chairPrompts.push(req.prompt);
      return {
        rawText: decisionBlock("Verified WAL architecture with bounded cache"),
        inputTokens: 90,
        outputTokens: 50,
        threadId: "th-chair",
      };
    });

    const result = await service.run({
      question: "Design crash-safe local caching",
      format: "fugu",
      maxVerificationRounds: 2,
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }],
      thinker: THINKER_MODEL,
      verifier: VERIFIER_MODEL,
      chair: CHAIR_MODEL,
    });

    expect(result.council.status).toBe("decided");
    expect(result.council.round).toBe(2);
    expect(result.council.plan?.subproblems).toEqual(["Eviction policy", "Crash recovery"]);
    expect(result.council.verifications).toHaveLength(2);
    expect(result.council.verifications[0]?.block.passed).toBe(false);
    expect(result.council.verifications[1]?.block.passed).toBe(true);
    expect(result.council.answers).toHaveLength(4);
    expect(result.council.critiques).toHaveLength(4);
    expect(voiceRefinementPrompts).toHaveLength(2);
    expect(voiceRefinementPrompts[0]).toContain("Specify WAL checkpoint cadence on idle");
    expect(voiceRefinementPrompts[0]).toContain("Bound memory cache size");
    expect(chairPrompts[0]).toContain("Round 1: passed=false, score=58");
    expect(chairPrompts[0]).toContain("Round 2: passed=true, score=94");
    expect(reduceCouncil(store.listEvents(result.council.id))).toEqual(result.council);
  });

  it("marks a failed voice absent and continues if >= 2 answers remain, and fails clearly if < 2 remain", async () => {
    const partialHarness = makeHarness((req) => {
      if (req.seatId === "seat-voice-c") {
        throw new Error("Quota exhausted for voice C");
      }
      if (
        req.role === "voice" &&
        (req.prompt.includes("anonymous peer cross-check") || req.prompt.includes("uriel-critique"))
      ) {
        const other = req.seatId === "seat-voice-a" ? ["B"] : ["A"];
        return {
          rawText: critiqueBlock(other),
          inputTokens: 20,
          outputTokens: 10,
          threadId: req.threadId ?? null,
        };
      }
      if (req.role === "voice") {
        return {
          rawText: answerBlock(`Answer from ${req.seatId}`),
          inputTokens: 30,
          outputTokens: 15,
          threadId: `th-${req.seatId}`,
        };
      }
      return {
        rawText: decisionBlock("Proceed with A and B consensus"),
        inputTokens: 40,
        outputTokens: 20,
        threadId: "th-chair",
      };
    });

    const partialResult = await partialHarness.service.run({
      question: "Pick queue backpressure strategy",
      format: "council",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }, { model: VOICE_GEMINI }],
      chair: CHAIR_MODEL,
    });

    expect(partialResult.council.status).toBe("decided");
    expect(partialResult.council.answers).toHaveLength(2);
    const absentSeat = partialResult.council.seats.find((s) => s.seatId === "seat-voice-c");
    expect(absentSeat?.status).toBe("absent");
    expect(absentSeat?.absentReason).toContain("Quota exhausted for voice C");

    const failedHarness = makeHarness((req) => {
      if (req.seatId === "seat-voice-b" || req.seatId === "seat-voice-c") {
        throw new Error("Provider offline");
      }
      return {
        rawText: answerBlock("Only A answered"),
        inputTokens: 20,
        outputTokens: 10,
        threadId: "th-a",
      };
    });

    const failedResult = await failedHarness.service.run({
      question: "Pick queue backpressure strategy",
      format: "council",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }, { model: VOICE_GEMINI }],
      chair: CHAIR_MODEL,
    });

    expect(failedResult.council.status).toBe("failed");
    expect(failedResult.council.error).toContain("at least 2 voice answers, got 1");
    expect(failedResult.council.error).toContain("Provider offline");
    expect(failedResult.council.decision).toBeNull();
  });

  it("promotes the highest-ranked voice via rankCouncilVoices when the chair fails", async () => {
    const chairRequests: CouncilTurnRequest[] = [];
    const { service, store } = makeHarness((req) => {
      if (req.role === "chair") {
        chairRequests.push(req);
        if (req.seatId === "seat-chair") {
          throw new Error("Chair provider timed out");
        }
        return {
          rawText: decisionBlock("Fallback chair decision from Voice B"),
          inputTokens: 80,
          outputTokens: 40,
          threadId: "th-fallback-chair",
        };
      }
      if (
        req.role === "voice" &&
        (req.prompt.includes("anonymous peer cross-check") || req.prompt.includes("uriel-critique"))
      ) {
        // A and C both rank B first -> B wins Borda score cleanly.
        const ranking =
          req.seatId === "seat-voice-a"
            ? ["B", "C"]
            : req.seatId === "seat-voice-c"
              ? ["B", "A"]
              : ["C", "A"];
        return {
          rawText: critiqueBlock(ranking),
          inputTokens: 25,
          outputTokens: 15,
          threadId: req.threadId ?? null,
        };
      }
      return {
        rawText: answerBlock(`Answer from ${req.seatId}`),
        inputTokens: 35,
        outputTokens: 20,
        threadId: `th-${req.seatId}`,
      };
    });

    const result = await service.run({
      question: "Choose database migration tool",
      format: "council",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }, { model: VOICE_GEMINI }],
      chair: CHAIR_MODEL,
    });

    expect(result.council.status).toBe("decided");
    expect(result.council.decision?.fallbackChair).toBe(true);
    expect(result.council.decision?.seatId).toBe("seat-voice-b");
    expect(result.council.decision?.block.recommendation).toBe(
      "Fallback chair decision from Voice B",
    );
    // The stand-in chair starts fresh: it must not continue the session it argued in.
    expect(chairRequests[1]?.threadId).toBeNull();
    const originalChair = result.council.seats.find((s) => s.seatId === "seat-chair");
    expect(originalChair?.status).toBe("failed");
    expect(chairRequests).toHaveLength(2);
    expect(chairRequests[1]?.model).toEqual(VOICE_CODEX);
    expect(reduceCouncil(store.listEvents(result.council.id))).toEqual(result.council);
  });

  it("performs one structured-block repair retry when a voice returns an invalid or missing fenced block", async () => {
    const attemptsBySeat = new Map<string, number>();
    const repairPrompts: string[] = [];

    const { service } = makeHarness((req) => {
      if (req.role === "voice") {
        const attempt = (attemptsBySeat.get(req.seatId) ?? 0) + 1;
        attemptsBySeat.set(req.seatId, attempt);
        if (req.seatId === "seat-voice-a" && attempt === 1) {
          return {
            rawText: "I forgot the fenced JSON block completely.",
            inputTokens: 30,
            outputTokens: 15,
            threadId: "th-voice-a-1",
          };
        }
        if (req.seatId === "seat-voice-a" && attempt === 2) {
          repairPrompts.push(req.prompt);
          expect(req.threadId).toBe("th-voice-a-1");
          return {
            rawText: answerBlock("Repaired answer from Voice A"),
            inputTokens: 20,
            outputTokens: 15,
            threadId: "th-voice-a-1",
          };
        }
        if (req.seatId === "seat-voice-b") {
          return {
            rawText: answerBlock("Valid answer from Voice B"),
            inputTokens: 30,
            outputTokens: 15,
            threadId: "th-voice-b",
          };
        }
        // Voice C fails first attempt AND fails repair attempt -> marked absent
        return {
          rawText: "Still broken JSON ```uriel-answer\n{bad json}\n```",
          inputTokens: 10,
          outputTokens: 10,
          threadId: "th-voice-c",
        };
      }
      return {
        rawText: decisionBlock("Decision after repair"),
        inputTokens: 50,
        outputTokens: 25,
        threadId: "th-chair",
      };
    });

    const result = await service.run({
      question: "Test structured repair",
      format: "quick_poll",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }, { model: VOICE_GEMINI }],
      chair: CHAIR_MODEL,
    });

    expect(result.council.status).toBe("decided");
    expect(repairPrompts).toHaveLength(1);
    expect(repairPrompts[0]).toContain("Missing fenced block");
    expect(repairPrompts[0]).toContain("```uriel-answer");
    expect(attemptsBySeat.get("seat-voice-a")).toBe(2);
    expect(attemptsBySeat.get("seat-voice-c")).toBe(2);
    expect(result.council.answers.find((a) => a.seatId === "seat-voice-a")?.block.position).toBe(
      "Repaired answer from Voice A",
    );
    expect(result.council.seats.find((s) => s.seatId === "seat-voice-c")?.status).toBe("absent");
  });

  it("cancels in-flight turns via cancel(councilId) and preserves already-answered voices", async () => {
    let voiceBStarted!: () => void;
    const voiceBGate = new Promise<void>((resolve) => {
      voiceBStarted = resolve;
    });
    let signalWasAborted = false;

    const { service, store } = makeHarness(async (req) => {
      if (req.seatId === "seat-voice-a") {
        return {
          rawText: answerBlock("Fast answer from A"),
          inputTokens: 20,
          outputTokens: 10,
          threadId: "th-a",
        };
      }
      voiceBStarted();
      return await new Promise<CouncilTurnResult>((_resolve, reject) => {
        req.signal?.addEventListener(
          "abort",
          () => {
            signalWasAborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    });

    const started = service.start({
      question: "Long running council",
      format: "council",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }],
      chair: CHAIR_MODEL,
    });

    await voiceBGate;
    // Allow Voice A's microtask completion to flush before cancelling.
    await new Promise((resolve) => setTimeout(resolve, 10));

    const cancelled = await service.cancel(started.id);
    expect(signalWasAborted).toBe(true);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.answers).toHaveLength(1);
    expect(cancelled.answers[0]?.label).toBe("A");
    expect(cancelled.seats.find((s) => s.seatId === "seat-voice-b")?.status).toBe("absent");
    expect(reduceCouncil(store.listEvents(started.id))).toEqual(cancelled);
  });

  const reply = (req: CouncilTurnRequest, rawText: string): CouncilTurnResult => ({
    rawText,
    inputTokens: 1,
    outputTokens: 1,
    threadId: `th-${req.seatId}`,
  });
  const duo = {
    voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }],
    chair: CHAIR_MODEL,
  };

  it("returns a follow-up's new round at once, while the voices are still answering", async () => {
    let followingUp = false;
    const { service } = makeHarness((req) => {
      if (!followingUp) {
        return reply(req, req.role === "chair" ? decisionBlock("Enable WAL") : answerBlock("Yes"));
      }
      return new Promise<CouncilTurnResult>((_resolve, reject) => {
        const stop = () => reject(new DOMException("Aborted", "AbortError"));
        req.signal?.addEventListener("abort", stop, { once: true });
      });
    });
    const first = await service.run({ question: "Enable WAL?", format: "quick_poll", ...duo });
    followingUp = true;

    const next = service.startFollowUp(first.council.id, "And backups?");

    expect(next).toMatchObject({ round: 2, question: "And backups?", status: "answering" });
    await service.cancel(first.council.id);
  });

  it.each([
    ["before the broken block", "Readers keep going during a write.\n```uriel-answer\n{oops}\n```"],
    ["after the broken block", "```uriel-answer\n{oops}\n```\nReaders keep going during a write."],
    [
      "after naming the tag",
      "I end with a ```uriel-answer block.\nReaders keep going during a write.\n```json\n{}\n```",
    ],
  ])("keeps the words %s when an answer had to be repaired", async (_where, broken) => {
    const { service } = makeHarness((req) => {
      if (req.role === "chair") return reply(req, decisionBlock("Enable WAL"));
      if (req.prompt.includes("did not contain a valid")) {
        const block = { position: "Yes", confidence: "high", keyPoints: [] };
        return reply(req, `\`\`\`uriel-answer\n${JSON.stringify(block)}\n\`\`\``);
      }
      if (req.seatId !== "seat-voice-a") return reply(req, answerBlock("No"));
      return reply(req, broken);
    });

    const result = await service.run({ question: "Enable WAL?", format: "quick_poll", ...duo });

    const repaired = result.council.answers.find((answer) => answer.label === "A");
    expect(repaired?.block.position).toBe("Yes");
    expect(repaired?.rawText).toContain("Readers keep going during a write.");
    expect(repaired?.rawText).not.toContain("{oops}");
  });

  it("tells a stand-in chair what was asked and decided before a follow-up", async () => {
    let followingUp = false;
    const chairPrompts: string[] = [];
    const { service } = makeHarness((req) => {
      if (req.role !== "chair") return reply(req, answerBlock("Yes"));
      if (followingUp) {
        chairPrompts.push(req.prompt);
        if (req.seatId === "seat-chair") throw new Error("out of quota");
      }
      return reply(req, decisionBlock("Turn on write-ahead logging"));
    });
    const first = await service.run({
      question: "Should the orders database use WAL?",
      format: "quick_poll",
      ...duo,
    });
    followingUp = true;

    await service.followUp(first.council.id, "And what about backing it up?");

    expect(chairPrompts).toHaveLength(2);
    expect(chairPrompts[1]).toContain("Should the orders database use WAL?");
    expect(chairPrompts[1]).toContain("Turn on write-ahead logging");
  });

  it("gives the cross-check, verifier and chair the council's context", async () => {
    const { service, calls } = makeHarness((req) => {
      if (req.role === "thinker") return reply(req, planBlock());
      if (req.role === "chair") return reply(req, decisionBlock("Enable WAL"));
      if (req.role === "verifier") {
        const passed = verificationBlock({ passed: true, winningLabel: "A", score: 90 });
        return reply(req, passed);
      }
      const checking = req.prompt.includes("anonymous peer cross-check");
      return reply(req, checking ? critiqueBlock(["B"]) : answerBlock("Yes"));
    });
    const context = "The database lives on a network share.";

    await service.run({
      question: "Enable WAL?",
      context,
      format: "fugu",
      thinker: THINKER_MODEL,
      verifier: VERIFIER_MODEL,
      ...duo,
    });

    const judges = calls.filter(
      (call) =>
        call.role === "chair" ||
        call.role === "verifier" ||
        call.prompt.includes("anonymous peer cross-check"),
    );
    expect(judges.length).toBeGreaterThanOrEqual(4);
    for (const call of judges) expect(call.prompt).toContain(context);
  });

  it("supports followUp, get, list(projectId), and group resolution", async () => {
    const group: Group = {
      id: "balanced",
      name: "Balanced",
      members: [
        { id: "m1", ref: VOICE_CLAUDE, seats: ["lead", "voice"], strength: "heavy", lens: null },
        {
          id: "m2",
          ref: VOICE_CODEX,
          seats: ["reviewer", "voice"],
          strength: "standard",
          lens: null,
        },
      ],
      policy: {
        maxParallel: 2,
        reviewersPerTask: 1,
        maxReviewRounds: 2,
        passScore: 80,
        usageCutoffPercent: 85,
        requirePlanApproval: true,
        requireFinalApproval: true,
        reviewIsolation: "allow_isolated",
        budget: { maxAgentTurns: null, maxMinutes: null },
      },
      advancedRouting: null,
    };

    const resolver: CouncilModelResolver = {
      getGroup: (id) => (id === "balanced" ? group : null),
      getDefaultGroup: () => group,
      listGroups: () => [group],
      listAvailableModels: () => [VOICE_CLAUDE, VOICE_CODEX],
    };

    const seenFollowUpPrompts: string[] = [];
    const { service, store } = makeHarness((req) => {
      if (req.prompt.includes("Previous Council Decision")) {
        seenFollowUpPrompts.push(req.prompt);
      }
      if (req.role === "voice") {
        return {
          rawText: answerBlock(
            `Answer to ${req.prompt.includes("backup") ? "follow-up" : "initial"}`,
          ),
          inputTokens: 25,
          outputTokens: 15,
          threadId: `th-${req.seatId}`,
        };
      }
      return {
        rawText: decisionBlock(
          req.prompt.includes("backup") ? "Use online backup API" : "Enable WAL",
        ),
        inputTokens: 35,
        outputTokens: 20,
        threadId: "th-chair",
      };
    }, resolver);

    const first = await service.run({
      question: "Enable WAL?",
      projectId: "proj-alpha",
      groupId: "balanced",
      format: "quick_poll",
    });
    const second = await service.run({
      question: "Separate scratch council",
      projectId: null,
      format: "quick_poll",
    });

    expect(service.get(first.council.id)?.id).toBe(first.council.id);
    const listed = (projectId?: string | null) =>
      service.list({ projectId, limit: 50 }).councils.map((c) => c.id);
    expect(listed()).toHaveLength(2);
    expect(listed("proj-alpha")).toEqual([first.council.id]);
    expect(listed(null)).toEqual([second.council.id]);

    const followed = await service.followUp(
      first.council.id,
      "How should we handle backup safety?",
    );
    expect(followed.status).toBe("decided");
    expect(followed.round).toBe(2);
    expect(followed.question).toBe("How should we handle backup safety?");
    expect(followed.decision?.block.recommendation).toBe("Use online backup API");
    // Both voices, and the chair that has to weigh what they answer.
    expect(seenFollowUpPrompts).toHaveLength(3);
    expect(seenFollowUpPrompts[0]).toContain("Enable WAL");
    expect(reduceCouncil(store.listEvents(first.council.id))).toEqual(followed);
  });

  it("stops fugu verification loop at maxVerificationRounds and triggers verifier/critique repair retries", async () => {
    let verifierCalls = 0;
    let critiqueCallsA = 0;
    const chairPrompts: string[] = [];

    const { service, store, sinkEvents } = makeHarness((req) => {
      if (req.role === "thinker") {
        return {
          rawText: planBlock(),
          inputTokens: 40,
          outputTokens: 20,
          threadId: "th-thinker",
        };
      }
      if (
        req.role === "voice" &&
        (req.prompt.includes("anonymous peer cross-check") || req.prompt.includes("uriel-critique"))
      ) {
        if (req.seatId === "seat-voice-a") {
          critiqueCallsA += 1;
          if (critiqueCallsA === 1) {
            // Self-ranking "A" is rejected by parseCouncilCritiqueBlock -> triggers 1 repair retry
            return {
              rawText: critiqueBlock(["A", "B"]),
              inputTokens: 15,
              outputTokens: 10,
              threadId: req.threadId ?? null,
            };
          }
          return {
            rawText: critiqueBlock(["B"]),
            inputTokens: 15,
            outputTokens: 10,
            threadId: req.threadId ?? null,
          };
        }
        return {
          rawText: critiqueBlock(["A"]),
          inputTokens: 15,
          outputTokens: 10,
          threadId: req.threadId ?? null,
        };
      }
      if (req.role === "voice") {
        return {
          rawText: answerBlock(`Draft from ${req.seatId}`),
          inputTokens: 25,
          outputTokens: 15,
          threadId: `th-${req.seatId}`,
        };
      }
      if (req.role === "verifier") {
        verifierCalls += 1;
        if (verifierCalls === 1) {
          // Contradictory passed: true with met: false -> triggers 1 repair retry
          return {
            rawText: [
              "Inconsistent review.",
              "```uriel-verification",
              JSON.stringify({
                passed: true,
                winningLabel: "A",
                score: 85,
                checks: [{ check: "Restart safety", met: false, evidence: "Missing fsync" }],
                requiredFixes: [],
              }),
              "```",
            ].join("\n"),
            inputTokens: 20,
            outputTokens: 10,
            threadId: "th-verifier",
          };
        }
        return {
          rawText: verificationBlock({
            passed: false,
            winningLabel: "A",
            score: 62,
            requiredFixes: [`Fix from verifier call ${verifierCalls}`],
          }),
          inputTokens: 25,
          outputTokens: 15,
          threadId: "th-verifier",
        };
      }
      chairPrompts.push(req.prompt);
      return {
        rawText: decisionBlock("Ship with explicit open risk notes"),
        inputTokens: 45,
        outputTokens: 25,
        threadId: "th-chair",
      };
    });

    const result = await service.run({
      question: "Design durable WAL replication",
      format: "fugu",
      maxVerificationRounds: 2,
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }],
      thinker: THINKER_MODEL,
      verifier: VERIFIER_MODEL,
      chair: CHAIR_MODEL,
    });

    expect(result.council.status).toBe("decided");
    expect(result.council.round).toBe(2);
    expect(result.council.verifications).toHaveLength(2);
    expect(result.council.verifications.every((v) => !v.block.passed)).toBe(true);
    expect(verifierCalls).toBe(3); // round 1 (invalid + repair) + round 2 (1 call)
    expect(critiqueCallsA).toBe(3); // round 1 (self-rank + repair) + round 2 (1 call)
    expect(chairPrompts[0]).toContain("Open issues: Fix from verifier call 2");
    expect(chairPrompts[0]).toContain("Open issues: Fix from verifier call 3");
    expect(sinkEvents.map((e) => e.event)).toEqual(store.listEvents(result.council.id));
    expect(reduceCouncil(store.listEvents(result.council.id))).toEqual(result.council);
  });

  it("falls through to the second-ranked voice when chair and #1 voice both fail, and validates errors cleanly", async () => {
    const { service } = makeHarness((req) => {
      if (req.role === "chair") {
        if (req.seatId === "seat-chair" || req.seatId === "seat-voice-b") {
          throw new Error(`Seat ${req.seatId} failed to chair`);
        }
        return {
          rawText: decisionBlock("Second-ranked fallback voice A chaired"),
          inputTokens: 40,
          outputTokens: 20,
          threadId: "th-fallback-a",
        };
      }
      if (
        req.role === "voice" &&
        (req.prompt.includes("anonymous peer cross-check") || req.prompt.includes("uriel-critique"))
      ) {
        // B ranked first by A; A ranked next.
        const ranking = req.seatId === "seat-voice-a" ? ["B"] : ["A"];
        return {
          rawText: critiqueBlock(ranking),
          inputTokens: 15,
          outputTokens: 10,
          threadId: req.threadId ?? null,
        };
      }
      return {
        rawText: answerBlock(`Proposal ${req.seatId}`),
        inputTokens: 20,
        outputTokens: 10,
        threadId: `th-${req.seatId}`,
      };
    });

    const result = await service.run({
      question: "Fallback chain test",
      format: "council",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }],
      chair: CHAIR_MODEL,
    });

    expect(result.council.status).toBe("decided");
    expect(result.council.decision?.fallbackChair).toBe(true);
    expect(result.council.decision?.seatId).toBe("seat-voice-a");

    // Pre-aborted AbortSignal returns cancelled without calling turnRunner
    const aborted = new AbortController();
    aborted.abort();
    const cancelledImmediate = await service.run(
      {
        question: "Aborted before start",
        format: "quick_poll",
        voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }],
      },
      { signal: aborted.signal },
    );
    expect(cancelledImmediate.council.status).toBe("cancelled");

    await expect(service.followUp(cancelledImmediate.council.id, "More?")).rejects.toThrow(
      ConflictError,
    );
    await expect(service.cancel("does-not-exist")).rejects.toThrow(NotFoundError);
    await expect(
      service.run({ question: "  ", voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }] }),
    ).rejects.toThrow(ValidationError);
  });

  /** A fugu run whose verifier never passes, scoring one round after another with `scores`. */
  const scoredFugu = (scores: readonly number[], voiceFailsFrom = Infinity) => {
    let verdicts = 0;
    const drafts = new Map<string, number>();
    const chairPrompts: string[] = [];
    const harness = makeHarness((req) => {
      if (req.role === "thinker") return reply(req, planBlock());
      if (req.role === "chair") {
        chairPrompts.push(req.prompt);
        return reply(req, decisionBlock("Enable WAL"));
      }
      if (req.role === "verifier") {
        const score = scores[verdicts] ?? 0;
        verdicts += 1;
        const fixes = [`fix ${verdicts}`];
        const block = { passed: false, winningLabel: "A", score, requiredFixes: fixes };
        return reply(req, verificationBlock(block));
      }
      if (req.prompt.includes("anonymous peer cross-check")) {
        return reply(req, critiqueBlock(req.seatId === "seat-voice-a" ? ["B"] : ["A"]));
      }
      const draft = (drafts.get(req.seatId) ?? 0) + 1;
      drafts.set(req.seatId, draft);
      if (draft >= voiceFailsFrom) throw new Error("out of quota");
      return reply(req, answerBlock(`Draft ${draft} from ${req.seatId}`));
    });
    const run = () =>
      harness.service.run({
        question: "Enable WAL?",
        format: "fugu",
        maxVerificationRounds: 2,
        thinker: THINKER_MODEL,
        verifier: VERIFIER_MODEL,
        ...duo,
      });
    return { ...harness, run, chairPrompts };
  };

  it("decides on the best-scored round, and still counts a follow-up from the last one", async () => {
    const { run, service, store, chairPrompts } = scoredFugu([80, 40]);

    const { council } = await run();

    expect(chairPrompts[0]).toContain("Draft 1 from seat-voice-a");
    expect(chairPrompts[0]).not.toContain("Draft 2 from");
    expect(chairPrompts[0]).toContain("answers of round 1");
    expect(council.decision?.round).toBe(1);
    expect(council.round).toBe(2);
    expect(reduceCouncil(store.listEvents(council.id))).toEqual(council);

    const next = await service.followUp(council.id, "And backups?");
    expect(next.answers.filter((answer) => answer.round === 2)).toHaveLength(2);
    expect(next.round).toBeGreaterThan(2);
  });

  it("decides on the last round when it scored best, without saying otherwise", async () => {
    const { run, chairPrompts } = scoredFugu([40, 80]);

    const { council } = await run();

    expect(council.decision?.round).toBe(2);
    expect(chairPrompts[0]).toContain("Draft 2 from seat-voice-a");
    expect(chairPrompts[0]).not.toContain("which verification scored highest");
  });

  it("keeps a scored round when the next one loses its voices", async () => {
    const { run, chairPrompts } = scoredFugu([55], 2);

    const { council } = await run();

    expect(council.status).toBe("decided");
    expect(council.decision?.round).toBe(1);
    expect(chairPrompts[0]).toContain("Draft 1 from seat-voice-b");
  });

  const PLAN_CHECKS = ["Handles restart without data loss", "Bounded memory usage"];
  const RESTART_FIX = "add the missing restart handling";

  /** A verdict that claims a pass, with whatever a case changes about it. */
  const claimedPass = (changes: object = {}): string => {
    const checks = PLAN_CHECKS.map((check) => ({ check, met: true, evidence: "seen" }));
    const block = { passed: true, winningLabel: "A", score: 90, checks, requiredFixes: [] };
    return `\`\`\`uriel-verification\n${JSON.stringify({ ...block, ...changes })}\n\`\`\``;
  };

  /** A fugu run whose verifier gives `turns` in order, then passes. A null turn throws. */
  const refusedFugu = (turns: readonly (string | null)[], maxVerificationRounds = 3) => {
    let turn = 0;
    const chairPrompts: string[] = [];
    const harness = makeHarness((req) => {
      if (req.role === "thinker") return reply(req, planBlock());
      if (req.role === "chair") {
        chairPrompts.push(req.prompt);
        return reply(req, decisionBlock("Enable WAL"));
      }
      if (req.role === "verifier") {
        const scripted = turn < turns.length ? turns[turn] : claimedPass();
        turn += 1;
        if (typeof scripted !== "string") throw new Error("verifier out of quota");
        return reply(req, scripted);
      }
      if (req.prompt.includes("anonymous peer cross-check")) {
        return reply(req, critiqueBlock(req.seatId === "seat-voice-a" ? ["B"] : ["A"]));
      }
      return reply(req, answerBlock(`Draft from ${req.seatId}`));
    });
    const run = () =>
      harness.service.run({
        question: "Enable WAL?",
        format: "fugu",
        maxVerificationRounds,
        thinker: THINKER_MODEL,
        verifier: VERIFIER_MODEL,
        ...duo,
      });
    return { ...harness, run, chairPrompts };
  };

  it.each([
    ["a fix it still asks for", { requiredFixes: [RESTART_FIX] }],
    ["no winner", { winningLabel: null }],
    ["one check too few", { checks: [{ check: PLAN_CHECKS[0], met: true, evidence: "seen" }] }],
  ])("keeps a refused pass with %s as a failed verdict and goes on", async (_what, changes) => {
    const refused = claimedPass(changes);
    const { run, store, chairPrompts } = refusedFugu([refused, refused]);

    const { council } = await run();

    expect(council.verifications.map((entry) => [entry.round, entry.block.passed])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(council.verifications[0]?.block).toMatchObject(changes);
    expect(council.decision?.round).toBe(2);
    expect(chairPrompts[0]).toContain("Round 1: passed=false, score=90");
    expect(reduceCouncil(store.listEvents(council.id))).toEqual(council);
  });

  it("sends the fixes of a refused pass to the voices and the chair", async () => {
    const refused = claimedPass({ requiredFixes: [RESTART_FIX] });
    const { run, calls, chairPrompts } = refusedFugu([refused, refused]);

    await run();

    const secondRound = calls.filter(
      (call) => call.role === "voice" && call.prompt.includes(RESTART_FIX),
    );
    expect(secondRound.map((call) => call.seatId)).toEqual(["seat-voice-a", "seat-voice-b"]);
    expect(chairPrompts[0]).toContain(`Open issues: ${RESTART_FIX}`);
  });

  it.each([
    ["fails", null],
    ["holds no block", "It passes, as I said."],
  ])("keeps a refused pass when the repair turn %s", async (_what, repair) => {
    const refused = claimedPass({ requiredFixes: [RESTART_FIX] });
    const { run } = refusedFugu([refused, repair], 1);

    const { council } = await run();

    expect(council.verifications).toHaveLength(1);
    expect(council.verifications[0]?.block).toMatchObject({
      passed: false,
      requiredFixes: [RESTART_FIX],
    });
    const verifier = council.seats.find((entry) => entry.role === "verifier");
    expect(verifier?.status).toBe("done");
    expect(verifier?.absentReason).not.toBeNull();
    expect(council.decision?.round).toBe(1);
  });

  it("keeps the first reply's fixes when the repair drops them and is refused too", async () => {
    const first = claimedPass({ requiredFixes: [RESTART_FIX] });
    const repair = claimedPass({ winningLabel: null });
    const { run } = refusedFugu([first, repair], 1);

    const { council } = await run();

    expect(council.verifications[0]?.block.requiredFixes).toEqual([RESTART_FIX]);
  });

  it("does not accept a repaired pass that only dropped the fixes it asked for", async () => {
    const first = claimedPass({ requiredFixes: [RESTART_FIX] });
    const { run, calls, store } = refusedFugu([first, claimedPass()]);

    const { council } = await run();

    expect(council.verifications.map((entry) => [entry.round, entry.block.passed])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(council.verifications[0]?.block.requiredFixes).toEqual([RESTART_FIX]);
    expect(
      calls.filter((call) => call.role === "voice" && call.prompt.includes(RESTART_FIX)),
    ).toHaveLength(2);
    expect(council.decision?.round).toBe(2);
    expect(reduceCouncil(store.listEvents(council.id))).toEqual(council);
  });

  it("accepts a repaired pass when the first reply was refused without asking for a fix", async () => {
    const first = claimedPass({ winningLabel: null });
    const { run } = refusedFugu([first, claimedPass()]);

    const { council } = await run();

    expect(council.verifications.map((entry) => [entry.round, entry.block.passed])).toEqual([
      [1, true],
    ]);
  });

  /** The reply with a comma too many, so that it is not JSON. */
  const withStrayComma = (reply: string): string => reply.replace(/\}\n```$/, ",}\n```");
  const NO_EVIDENCE = PLAN_CHECKS.map((check) => ({ check, met: true, evidence: "" }));

  it.each([
    ["a score with a decimal", claimedPass({ score: 92.5, requiredFixes: [RESTART_FIX] })],
    [
      "a check without evidence",
      claimedPass({ checks: NO_EVIDENCE, requiredFixes: [RESTART_FIX] }),
    ],
    ["a fix that is not in a list", claimedPass({ requiredFixes: RESTART_FIX })],
    ["a stray comma", withStrayComma(claimedPass({ requiredFixes: [RESTART_FIX] }))],
  ])("keeps the fixes of a pass with %s when the repair drops them", async (_what, first) => {
    const { run, calls, chairPrompts, store } = refusedFugu([first, claimedPass()]);

    const { council } = await run();

    expect(council.verifications.map((entry) => [entry.round, entry.block.passed])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(council.verifications[0]?.block.requiredFixes).toEqual([RESTART_FIX]);
    expect(
      calls.filter((call) => call.role === "voice" && call.prompt.includes(RESTART_FIX)),
    ).toHaveLength(2);
    expect(chairPrompts[0]).toContain(`Open issues: ${RESTART_FIX}`);
    expect(reduceCouncil(store.listEvents(council.id))).toEqual(council);
  });

  const ONE_UNMET = PLAN_CHECKS.map((check, index) => ({
    check,
    met: index > 0,
    evidence: "seen",
  }));

  it.each([
    ["a pass the rules refuse", claimedPass({ checks: ONE_UNMET })],
    ["a pass with a score with a decimal", claimedPass({ checks: ONE_UNMET, score: 92.5 })],
    [
      "a failure that could not be read",
      claimedPass({ passed: false, checks: ONE_UNMET, score: 1.5 }),
    ],
    ["a reply with a stray comma", withStrayComma(claimedPass({ checks: ONE_UNMET }))],
    [
      "a block under another tag",
      claimedPass({ checks: ONE_UNMET }).replace("uriel-verification", "json"),
    ],
  ])("does not let the repair turn pass a check left unmet in %s", async (_what, first) => {
    const { run } = refusedFugu([first, claimedPass()]);

    const { council } = await run();

    expect(council.verifications.map((entry) => [entry.round, entry.block.passed])).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(council.verifications[0]?.block.checks.map((check) => check.met)).toEqual([false, true]);
  });

  it("accepts the repair of an unreadable reply that held nothing against the answers", async () => {
    const { run } = refusedFugu([claimedPass({ score: 92.5 }), claimedPass()]);

    const { council } = await run();

    expect(council.verifications.map((entry) => [entry.round, entry.block.passed])).toEqual([
      [1, true],
    ]);
  });

  it("shows each reader the answers in an order of its own, the same every time", async () => {
    const voices = [VOICE_CLAUDE, VOICE_CODEX, VOICE_GEMINI, VOICE_CLAUDE, VOICE_CODEX];
    const labels = ["A", "B", "C", "D", "E"];
    const shownTo = async () => {
      const { service, calls } = makeHarness((req) => {
        if (req.role === "thinker") return reply(req, planBlock());
        if (req.role === "chair") return reply(req, decisionBlock("Enable WAL"));
        if (req.role === "verifier") {
          const passed = { passed: true, winningLabel: "A", score: 90 };
          return reply(req, verificationBlock(passed));
        }
        if (!req.prompt.includes("anonymous peer cross-check")) {
          return reply(req, answerBlock("Yes"));
        }
        const own = /You are Voice (\w)/.exec(req.prompt)?.[1];
        return reply(req, critiqueBlock(labels.filter((label) => label !== own)));
      });
      await service.run({
        question: "Enable WAL?",
        format: "fugu",
        voices: voices.map((model) => ({ model })),
        chair: CHAIR_MODEL,
        thinker: THINKER_MODEL,
        verifier: VERIFIER_MODEL,
      });
      return calls
        .filter((call) => call.prompt.includes("### Answer "))
        .map((call) => [
          call.seatId,
          [...call.prompt.matchAll(/### Answer (\w)/g)].map((match) => match[1]).join(""),
        ])
        .sort();
    };

    const first = await shownTo();

    expect(first).toEqual(await shownTo());
    expect(first).toHaveLength(7);
    const everyone = first.filter(([seat]) => !seat!.startsWith("seat-voice"));
    expect(new Set(everyone.map(([, order]) => order)).size).toBeGreaterThan(1);
    expect(first.some(([, order]) => order !== [...order!].sort().join(""))).toBe(true);
  });

  it("asks a voice to repair its ballot with the labels it was shown", async () => {
    const repairs: string[] = [];
    const { service } = makeHarness((req) => {
      if (req.role === "chair") return reply(req, decisionBlock("Enable WAL"));
      if (req.prompt.includes("did not contain a valid")) {
        repairs.push(req.prompt);
        return reply(req, critiqueBlock(["B", "C"]));
      }
      if (!req.prompt.includes("anonymous peer cross-check")) return reply(req, answerBlock("Yes"));
      if (req.seatId === "seat-voice-a") return reply(req, critiqueBlock(["B", "B"]));
      return reply(req, critiqueBlock(req.seatId === "seat-voice-b" ? ["A", "C"] : ["A", "B"]));
    });

    const { council } = await service.run({
      question: "Enable WAL?",
      format: "council",
      voices: [{ model: VOICE_CLAUDE }, { model: VOICE_CODEX }, { model: VOICE_GEMINI }],
      chair: CHAIR_MODEL,
    });

    expect(repairs).toHaveLength(1);
    expect(repairs[0]).toContain("more than once");
    expect(repairs[0]).toMatch(/"ranking":\["(B","C|C","B)"\]/);
    expect(council.critiques).toHaveLength(3);
  });
});
