import type { Failure, ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";
import { aProviderEntry, aThread } from "@tests/support/entities.js";

import { noteUsageLimits, UsageLimits } from "./usageLimits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-27T10:00:00.000Z");
const at = (hours: number) => new Date(START + hours * HOUR).toISOString();
const OPUS = { profileId: "claude", model: "opus" };

function limitFailure(resetsAt?: string): Failure {
  const failure = { class: "usage_limit" as const, message: "limit", retryable: false };
  return resetsAt === undefined ? failure : { ...failure, resetsAt };
}

/** Limits on an account whose windows read as given, by percent used and hours to the reset. */
function limitsWith(windows: Array<[number, number | null]> | "unreadable") {
  const time = { now: START, reads: 0 };
  const entry: ProviderEntry = aProviderEntry("claude");
  const read = (next: Array<[number, number | null]>) => {
    entry.quota = {
      profileId: "claude",
      windows: next.map(([usedPercent, hours], index) => ({
        id: `w${index}`,
        label: "Window",
        usedPercent,
        resetsAt: hours === null ? null : at(hours),
        pool: null,
      })),
      readAt: at(0),
      source: "cli-call",
    };
  };
  read(windows === "unreadable" ? [] : windows);
  const limits = new UsageLimits({
    now: () => time.now,
    providers: {
      getEntry: () => entry,
      refreshQuota: () => {
        time.reads += 1;
        return windows === "unreadable"
          ? Promise.reject(new Error("offline"))
          : Promise.resolve(entry);
      },
    },
  });
  return { limits, time, read };
}

describe("a usage limit that a turn ran into", () => {
  it("lasts until the time the provider names, and no quota is read for it", async () => {
    const { limits, time } = limitsWith([[100, 5]]);
    await limits.add(OPUS, limitFailure(at(2)));
    expect(limits.known()).toEqual([{ ...OPUS, until: START + 2 * HOUR }]);
    expect(time.reads).toBe(0);
    time.now += 2 * HOUR;
    expect(limits.known()).toEqual([]);
  });

  it("lasts until the reset of the account's fullest window when the provider names no time", async () => {
    const { limits, time } = limitsWith([
      [97, 100],
      [100, 3],
    ]);
    await limits.add(OPUS, limitFailure());
    expect(limits.known()).toEqual([{ ...OPUS, until: START + 3 * HOUR }]);
    expect(time.reads).toBe(1);
  });

  it("lasts an hour at most beside a window that is only nearly full, and is unknown beside room", async () => {
    // A provider that has had too many requests for some seconds says no more than that either.
    for (const [hours, lasts] of [
      [120, 1],
      [0.5, 0.5],
    ] as const) {
      const nearly = limitsWith([[93, hours]]);
      await nearly.limits.add(OPUS, limitFailure());
      expect(nearly.limits.known()).toMatchObject([{ until: START + lasts * HOUR }]);
    }
    const roomy = limitsWith([[60, 3]]);
    await roomy.limits.add(OPUS, limitFailure());
    expect(roomy.limits.known()).toMatchObject([{ until: null }]);
  });

  it("is forgotten after an hour, or when the owner tries again, if nobody knows its end", async () => {
    for (const forget of ["time", "owner"]) {
      const { limits, time } = limitsWith("unreadable");
      await limits.add(OPUS, limitFailure());
      await limits.add({ ...OPUS, model: "sonnet" }, limitFailure(at(9)));
      expect(limits.known()).toHaveLength(2);
      if (forget === "time") time.now += HOUR;
      else limits.forget([]);
      expect(limits.known()).toMatchObject([{ model: "sonnet" }]);
    }
  });

  it("is forgotten with a known end too when the owner tries its account again", async () => {
    const { limits } = limitsWith([]);
    await limits.add(OPUS, limitFailure(at(9)));
    await limits.add({ ...OPUS, profileId: "codex" }, limitFailure(at(9)));
    limits.forget(["claude"]);
    expect(limits.known()).toMatchObject([{ profileId: "codex" }]);
  });

  it("is over early when the window that was full has room again", async () => {
    const { limits, read } = limitsWith([[89, 4]]);
    await limits.add(OPUS, limitFailure(at(4)));
    // The reading may still be from before the limit, and then it proves nothing.
    expect(limits.known()).toHaveLength(1);
    read([[100, 4.01]]);
    expect(limits.known()).toHaveLength(1);
    read([[2, 9]]);
    expect(limits.known()).toEqual([]);
  });

  it("is not over because a window has room that never held it back", async () => {
    const { limits, read } = limitsWith([
      [100, 4],
      [5, 90],
    ]);
    await limits.add(OPUS, limitFailure(at(24)));
    expect(limits.known()).toHaveLength(1);
    read([
      [0, 9],
      [6, 90],
    ]);
    expect(limits.known()).toHaveLength(1);
  });
});

describe("noteUsageLimits", () => {
  function noted(failure: Failure | null, tookMs = 0) {
    const { limits, time } = limitsWith([]);
    const worked: string[] = [];
    const outcome: TeamTurnOutcome = {
      runId: "r",
      status: failure === null ? "completed" : "failed",
      finalText: "",
      failure,
      tokens: null,
    };
    const threads = {
      runTeamTurn: () => {
        time.now += tookMs;
        return Promise.resolve(outcome);
      },
    } as unknown as ThreadServicePort;
    const service = noteUsageLimits(threads, limits, {
      threadOf: () => aThread({ id: "th", profileId: "claude", model: { model: "opus" } }),
      now: () => time.now,
      onWorked: ({ id }) => worked.push(id),
    });
    const run = () => service.runTeamTurn("th", { text: "go", attachments: [] });
    return { limits, worked, run };
  }

  it("remembers the limit of the turn's own account and model", async () => {
    const { limits, run } = noted(limitFailure(at(2)));
    expect((await run()).failure).toMatchObject({ class: "usage_limit" });
    expect(limits.known()).toEqual([{ ...OPUS, until: START + 2 * HOUR }]);
  });

  it("takes any failure that names a later time for a limit, and no other", async () => {
    const later = { class: "provider_error" as const, message: "try later", retryable: true };
    const named = noted({ ...later, resetsAt: at(1) });
    expect((await named.run()).failure).toMatchObject({ class: "usage_limit" });
    expect(named.limits.known()).toHaveLength(1);
    const unnamed = noted(later);
    expect((await unnamed.run()).failure).toMatchObject({ class: "provider_error" });
    expect(unnamed.limits.known()).toEqual([]);
  });

  it("says when a turn got somewhere: it was answered, or worked for a minute", async () => {
    for (const [failure, tookMs, count] of [
      [null, 0, 1],
      [limitFailure(at(9)), MINUTE, 1],
      [limitFailure(at(9)), 5_000, 0],
    ] as const) {
      const { worked, run } = noted(failure, tookMs);
      await run();
      expect(worked).toHaveLength(count);
    }
  });
});
