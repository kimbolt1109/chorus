import type { Lesson, LessonsBlock, PlaybookSnapshot, Reflection } from "@chorus/core";

import type { CouncilTurnRequest, CouncilTurnRunner } from "@/domain/council/councilPorts.js";

const AT = "2026-12-23T00:00:00.000Z";

export function aLesson(overrides: Partial<Lesson> = {}): Lesson {
  return {
    id: "lesson-1",
    role: "builder",
    projectId: "project-1",
    kinds: [],
    rule: "Read the callers before you change a signature.",
    why: "Two tasks were sent back for it.",
    origin: "run",
    sourceRunId: "run-1",
    status: "proposed",
    assigned: 0,
    results: [],
    decision: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

export function aReflection(overrides: Partial<Reflection> = {}): Reflection {
  return {
    id: "reflection-1",
    runId: "run-1",
    projectId: "project-1",
    goal: "Ship it",
    model: { profileId: "claude-main", model: "opus" },
    status: "done",
    note: "Both failures share one cause.",
    lessonIds: ["lesson-1"],
    evidenceKey: "0123456789abcdef",
    inputTokens: 1200,
    outputTokens: 90,
    at: AT,
    ...overrides,
  };
}

export function aPlaybookSnapshot(): PlaybookSnapshot {
  return {
    mode: "suggest",
    lessons: [],
    reflections: [aReflection()],
    latestRunId: "run-1",
    minPerSide: 6,
    maxPerSide: 20,
  };
}

export function lessonsReply(block: Partial<LessonsBlock>): string {
  const value = { anyProject: null, thisProject: null, note: "Looked at it.", ...block };
  return `Here is what I found.\n\n\`\`\`chorus-lessons\n${JSON.stringify(value)}\n\`\`\``;
}

export interface ScriptedTurns extends CouncilTurnRunner {
  readonly requests: CouncilTurnRequest[];
}

/** Answers read-only turns from a list, repeating the last answer; an Error is thrown. */
export function scriptedTurns(...replies: Array<string | Error>): ScriptedTurns {
  const requests: CouncilTurnRequest[] = [];
  return {
    requests,
    runTurn: async (request) => {
      requests.push(request);
      const reply = replies[Math.min(requests.length, replies.length) - 1];
      if (reply === undefined) throw new Error("no scripted reply");
      if (reply instanceof Error) throw reply;
      return { rawText: reply, inputTokens: 1000, outputTokens: 50, threadId: null };
    },
  };
}
