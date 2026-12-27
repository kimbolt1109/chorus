import { expect, it } from "vitest";

import { describeNoAnswer, requestLimitMs } from "./requestLimits.js";

it("waits longer for what runs git hooks or talks to a remote than for anything else", () => {
  expect(requestLimitMs("threads.interrupt")).toBe(30_000);
  expect(requestLimitMs("toString")).toBe(30_000);
  const slow = ["git.commit", "git.push", "git.mergePullRequest", "teams.finish", "teams.skipTask"];
  for (const method of slow) {
    expect(requestLimitMs(method), method).toBeGreaterThan(30_000);
  }
});

it("does not call a request failed when only the answer is missing", () => {
  expect(describeNoAnswer(30_000)).toBe(
    "No answer after 30 seconds. Uriel may still be working on this, so check before you try again.",
  );
  expect(describeNoAnswer(180_000)).toMatch(/^No answer after 3 minutes\./);
});
