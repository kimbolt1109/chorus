import type { Failure, TeamTask } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aTeamTask, aThread } from "@tests/support/entities.js";

import { OutageNotices, type OutageNoticesDeps } from "./outageNotices.js";
import type { OutageWait } from "./providerOutages.js";

const OVERLOADED: Failure = { class: "provider_error", message: "overloaded", retryable: true };
const AT = Date.parse("2026-12-27T00:00:00.000Z");

function setup() {
  const posts: string[] = [];
  let task: TeamTask = aTeamTask();
  const deps = {
    store: {
      getThread: (id: string) =>
        aThread({
          id,
          title: id,
          profileId: "claude-main",
          team: { runId: "team-1", taskId: "task-1", role: "worker" },
        }),
    },
    providers: { getEntry: () => null },
    persistence: {
      note: (write: () => unknown) => void write(),
      postSystem: (_: string, text: string) => void posts.push(text),
      updateTask: (_: string, __: string, change: (current: TeamTask) => TeamTask) =>
        (task = change(task)),
    },
  } as unknown as OutageNoticesDeps;
  const notices = new OutageNotices(deps);
  const waits = (threadId: string, over: Partial<OutageWait>) =>
    notices.onLongWait(
      threadId,
      { profileId: "claude-main", tries: 2, since: AT, nextTryAt: AT, isAlone: false, ...over },
      OVERLOADED,
    );
  return { notices, posts, waits, task: () => task };
}

describe("what the owner is told of a provider that does not answer", () => {
  it("is said once for all turns of an account, and again for its next outage", () => {
    const { posts, waits, task } = setup();
    for (const [thread, tries] of [
      ["a", 2],
      ["b", 2],
      ["a", 3],
    ] as const)
      waits(thread, { tries });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(/^claude-main is unavailable \(overloaded\)\. "a" waits/);
    expect(task().outage).toMatchObject({ profileId: "claude-main" });
    waits("a", { since: AT + 1 });
    expect(posts).toHaveLength(2);
  });

  it("is said once more for a turn that fails although the account answers others", () => {
    const { notices, posts, waits, task } = setup();
    waits("a", {});
    for (let tries = 3; tries < 9; tries += 1) waits("a", { tries, isAlone: true });
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatch(/^claude-main answers others, but not "a" \(overloaded\)\./);

    notices.onOver("a", { status: "completed" });
    expect(posts.slice(2)).toEqual(['"a" has an answer again and goes on.']);
    expect(task().outage).toBeUndefined();
  });

  it("names no outage when only the agent stopped, and says when that is given up", () => {
    const { notices, posts, waits, task } = setup();
    for (let tries = 2; tries < 5; tries += 1) waits("a", { tries, hasCrashed: true });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(
      /^"a" stopped with an error 3 times \(overloaded\)\. It is tried again at .*, and given up after about half an hour\. You can also retry the task on another account/,
    );
    expect(task().outage).toMatchObject({ profileId: "claude-main" });

    notices.onOver("a", { status: "completed" });
    expect(posts.slice(1)).toEqual(['"a" has an answer again and goes on.']);
  });

  it("does not say that a turn goes on when it was given up", () => {
    const { notices, posts, waits } = setup();
    waits("a", { isAlone: true });
    notices.onOver("a", { status: "failed" });
    expect(posts).toHaveLength(1);
  });
});
