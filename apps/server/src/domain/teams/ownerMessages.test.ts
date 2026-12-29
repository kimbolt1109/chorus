import type { ThreadStatus, TurnInput } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import type {
  TeamTurnOptions,
  TeamTurnOutcome,
  ThreadServicePort,
} from "@/domain/threads/threadPorts.js";
import { getLogger } from "@/lib/logger.js";
import { aProject, aTeamRun, aThread } from "@tests/support/entities.js";
import { createStreamRig } from "@tests/support/streams.js";

import { OwnerMessages } from "./ownerMessages.js";
import { TeamPersistence } from "./teamPersistence.js";

const RUN = "run-1";

const outcome = (status: TeamTurnOutcome["status"]): TeamTurnOutcome => ({
  runId: "r",
  status,
  finalText: "",
  failure: null,
  tokens: null,
});

/** A run whose turns last until the test ends them, and whose agents all take a message. */
function setUp(threadIds: readonly string[] = ["th-a"]) {
  const rig = createStreamRig();
  const putThread = (id: string, status: ThreadStatus = "idle") =>
    rig.unitOfWork.run((tx) => {
      const team = { runId: RUN, taskId: id, role: "worker" as const };
      tx.putThread(aThread({ id, title: `Worker: ${id}`, status, team }));
    });
  rig.unitOfWork.run((tx) => {
    tx.putProject(aProject());
    tx.putTeamRun(aTeamRun({ id: RUN, status: "running" }));
  });
  for (const id of threadIds) putThread(id);

  const prompts: string[] = [];
  /** What each turn would be sent if it started now. */
  const promptsAtStart: Array<(() => string) | undefined> = [];
  const steered: string[] = [];
  const running: Array<(ended: TeamTurnOutcome) => void> = [];
  const steer = vi.fn(async (_threadId: string, input: TurnInput) => {
    steered.push(input.text);
    return true;
  });
  const threads = {
    runTeamTurn: (_threadId: string, input: TurnInput, options?: TeamTurnOptions) => {
      prompts.push(input.text);
      promptsAtStart.push(options?.textAtStart);
      return new Promise<TeamTurnOutcome>((resolve) => running.push(resolve));
    },
    steerTeamTurn: steer,
  } as unknown as ThreadServicePort;
  const owner = new OwnerMessages({
    store: rig.store,
    persistence: new TeamPersistence(rig.store, rig.unitOfWork),
    threads,
    logger: getLogger("test"),
  });
  const told = owner.tellBeforeTurns(threads);
  /** Starts a turn; what it returns ends it. */
  const start = (options?: TeamTurnOptions, threadId = "th-a") => {
    const ended = told.runTeamTurn(threadId, { text: "Do it.", attachments: [] }, options);
    return async (status: TeamTurnOutcome["status"] = "completed") => {
      running.shift()!(outcome(status));
      await ended;
    };
  };
  const givenTo = (text: string): string[] | undefined =>
    rig.store.listTeamMessages(RUN, { limit: 50 }).find((message) => message.text === text)
      ?.deliveredTo;
  const post = (text: string, to = "all") => owner.post(RUN, to, text);
  return { rig, owner, post, start, prompts, promptsAtStart, steered, steer, givenTo, putThread };
}

/** Lets everything that waits for nothing but promises happen. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("a message that is told in the middle of a turn", () => {
  it("is told again, with what the prompt held, when that turn fails", async () => {
    const { post, start, prompts, steered, givenTo } = setUp();
    post("First: split it");
    const end = start();
    post("Second: no emojis");
    await settled();
    expect(steered).toEqual([expect.stringContaining("Second: no emojis")]);
    expect(steered[0]).not.toContain("First: split it");
    expect([givenTo("First: split it"), givenTo("Second: no emojis")]).toEqual([
      ["th-a"],
      ["th-a"],
    ]);

    await end("failed");
    expect([givenTo("First: split it"), givenTo("Second: no emojis")]).toEqual([[], []]);
    await start()();
    expect(prompts[1]).toMatch(/First: split it[\s\S]*Second: no emojis/);
    await start()();
    expect(prompts[2]).toBe("Do it.");
  });

  it("does not count as given when the turn failed before the agent's CLI had taken it", async () => {
    const { post, start, prompts, steer, givenTo } = setUp();
    let take: (isTaken: boolean) => void = () => undefined;
    steer.mockImplementationOnce(() => new Promise((resolve) => (take = resolve)));
    const end = start();
    post("No emojis");
    await settled();
    await end("failed");
    take(true);
    await settled();

    expect(givenTo("No emojis")).toEqual([]);
    await start()();
    expect(prompts[1]).toContain("No emojis");
  });

  it("is not told twice when another one follows before it has been taken", async () => {
    const { post, start, steered, steer } = setUp();
    let take: (isTaken: boolean) => void = () => undefined;
    steer.mockImplementationOnce((_threadId, { text }) => {
      steered.push(text);
      return new Promise((resolve) => (take = resolve));
    });
    const end = start();
    post("First");
    await settled();
    post("Second");
    await settled();
    take(true);
    await settled();
    await end();
    expect(steered).toHaveLength(2);
    expect(steered[0]).toContain("First");
    expect(steered[1]).toContain("Second");
    expect(steered[1]).not.toContain("First");
  });
});

describe("a turn that answers one narrow question", () => {
  it("is told nothing, neither in its prompt nor in the middle; the next real turn is", async () => {
    const { post, start, prompts, steered, givenTo } = setUp();
    post("Before");
    const end = start({ withoutOwnerMessages: true });
    post("Meanwhile");
    await settled();
    await end();
    expect(prompts).toEqual(["Do it."]);
    expect(steered).toEqual([]);
    expect(givenTo("Meanwhile")).toEqual([]);

    await start()();
    expect(prompts[1]).toMatch(/Before[\s\S]*Meanwhile/);
  });

  it("is told nothing either while a real turn of the same agent waits behind it", async () => {
    const { post, start, steered } = setUp();
    const endQuestion = start({ withoutOwnerMessages: true });
    const endTurn = start();
    post("Too early");
    await settled();
    expect(steered).toEqual([]);

    await endQuestion();
    post("Now");
    await settled();
    expect(steered).toEqual([expect.stringMatching(/Too early[\s\S]*Now/)]);
    await endTurn();
  });
});

describe("a turn that had to wait for another one of its agent", () => {
  it("starts with everything said until then, in one piece, and gives it again when it fails", async () => {
    const { post, start, prompts, promptsAtStart, givenTo } = setUp();
    const endQuestion = start({ withoutOwnerMessages: true });
    post("First");
    const endTurn = start();
    expect(prompts[1]).toContain("First");
    post("Second");
    await settled();
    expect(givenTo("Second")).toEqual([]);

    await endQuestion();
    const prompt = promptsAtStart[1]!();
    expect(prompt).toMatch(/^Do it\.[\s\S]*First[\s\S]*Second/);
    expect(prompt.split("From the owner of this project")).toHaveLength(2);
    expect(promptsAtStart[1]!()).toBe(prompt);
    expect([givenTo("First"), givenTo("Second")]).toEqual([["th-a"], ["th-a"]]);

    await endTurn("failed");
    expect([givenTo("First"), givenTo("Second")]).toEqual([[], []]);
  });

  it("does not repeat what its agent was told in the turn before", async () => {
    const { post, start, steered, promptsAtStart, putThread } = setUp();
    // The owner's own turn in the agent's thread, which the team's waits for.
    putThread("th-a", "running");
    const endTurn = start();
    post("No emojis");
    await settled();
    expect(steered).toEqual([expect.stringContaining("No emojis")]);
    expect(promptsAtStart[0]!()).toBe("Do it.");
    await endTurn();
  });

  it("is not asked for its words again when it answers one narrow question", async () => {
    const { start, promptsAtStart } = setUp();
    await start({ withoutOwnerMessages: true })();
    expect(promptsAtStart).toEqual([undefined]);
  });
});

describe("posting a message", () => {
  it("asks only the agents at work, and reads the run's messages for no other", async () => {
    const { rig, owner, post, start, steer, putThread } = setUp(["th-a", "th-b", "th-c"]);
    const end = start({}, "th-b");
    // A turn the owner started in the agent's own thread.
    putThread("th-c", "running");
    const read = vi.spyOn(rig.store, "listTeamMessages");
    post("Use tabs");
    await settled();
    expect(steer.mock.calls.map(([threadId]) => threadId)).toEqual(["th-b", "th-c"]);
    expect(read).toHaveBeenCalledTimes(2);

    await end();
    read.mockClear();
    putThread("th-c", "idle");
    owner.post(RUN, "all", "And no emojis");
    await settled();
    expect(steer).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();
  });
});
