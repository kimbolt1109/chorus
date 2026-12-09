import type { Council } from "@chorus/core";

/** A council that has just started: two voices and a chair, nothing answered yet. */
export function aCouncil(overrides: Partial<Council> = {}): Council {
  return {
    id: "council-1",
    projectId: null,
    groupId: null,
    question: "Should the cache survive a restart?",
    context: null,
    format: "council",
    status: "answering",
    round: 1,
    maxVerificationRounds: 2,
    seats: [
      {
        seatId: "seat-voice-a",
        label: "A",
        role: "voice",
        model: { profileId: "profile-a", model: "model-a" },
        lens: null,
        threadId: null,
        status: "pending",
        absentReason: null,
      },
      {
        seatId: "seat-voice-b",
        label: "B",
        role: "voice",
        model: { profileId: "profile-b", model: "model-b" },
        lens: null,
        threadId: null,
        status: "pending",
        absentReason: null,
      },
    ],
    plan: null,
    answers: [],
    critiques: [],
    verifications: [],
    decision: null,
    error: null,
    createdAt: "2026-12-09T10:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}
