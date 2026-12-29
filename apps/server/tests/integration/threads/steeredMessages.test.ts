import {
  ConflictError,
  ProviderError,
  type AdapterEvent,
  type Attachment,
  type ProviderAdapter,
} from "@chorus/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import {
  createConversationRig,
  type ConversationRig,
  type ConversationRigOptions,
} from "./conversationRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;

const HELD: ReplayScenario = {
  id: "held",
  title: "Asks before it goes on",
  match: "^fix the parser",
  steps: [
    { type: "text", text: "I will change src/old." },
    {
      type: "question",
      title: "Go on?",
      questions: [
        { id: "go", prompt: "Go on?", choices: ["yes"], multiSelect: false, allowFreeText: false },
      ],
    },
    { type: "text", text: "Done in src/new." },
  ],
};
const SHOT: Attachment = {
  id: "shot",
  kind: "image",
  name: "layout.png",
  mime: "image/png",
  path: "C:/shots/layout.png",
  bytes: 10,
};

/** The simulator takes no images; the message is stored by the thread, not by the provider. */
const withoutImages = (replay: ProviderAdapter, steer?: () => Promise<void>): ProviderAdapter => ({
  profile: replay.profile,
  capabilities: () => replay.capabilities(),
  probe: () => replay.probe(),
  readQuota: () => replay.readQuota(),
  open: async (options) => {
    const session = await replay.open(options);
    const plain = session.steer.bind(session);
    session.steer = steer ?? ((input) => plain({ ...input, attachments: [] }));
    return session;
  },
});

/** Is still in the middle of a sentence when it asks. */
const midSentence = (replay: ProviderAdapter): ProviderAdapter => ({
  profile: replay.profile,
  capabilities: () => replay.capabilities(),
  probe: () => replay.probe(),
  readQuota: () => replay.readQuota(),
  open: async (options) => {
    const session = await replay.open(options);
    const { events } = session;
    const more = async function* (): AsyncGenerator<AdapterEvent> {
      for await (const event of events) {
        if (event.type === "request.opened") {
          const item = { id: "half", type: "assistant_message", status: "running" } as const;
          yield { type: "item.updated", item: { ...item, text: "Now I", streaming: true } };
        }
        yield event;
      }
    };
    return Object.defineProperty(session, "events", { value: more() });
  },
});

describe("a message sent into a running turn", () => {
  const rigs: ConversationRig[] = [];

  afterEach(async () => {
    for (const { rig } of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  async function hold(options: ConversationRigOptions = {}) {
    const made = await createConversationRig({ scenarios: [HELD], ...options });
    rigs.push(made);
    const { rig, projectId } = made;
    const thread = await rig.threads.create({
      projectId,
      profileId: "codex",
      model: { model: "replay-fast" },
      mode: "full",
      worktree: null,
    });
    const send = (text: string, delivery: "queue" | "steer", attachments: Attachment[] = []) =>
      rig.threads.send({ threadId: thread.id, text, attachments, delivery });
    const { runId } = await send("fix the parser", "queue");
    const asked = () => rig.store.listRequests(thread.id, { status: "open" })[0];
    await rig.waitFor(() => asked() !== undefined, WAIT_MS);
    const finish = async () => {
      await rig.threads.respond({
        threadId: thread.id,
        requestId: asked()!.request.id,
        decision: { type: "answers", answers: { go: "yes" } },
      });
      await rig.waitFor(() => rig.store.getThread(thread.id)?.status === "idle", WAIT_MS);
    };
    const said = () =>
      made
        .itemsOf(runId)
        .flatMap((item) =>
          item.type === "user_message" || item.type === "assistant_message"
            ? [`${item.type === "user_message" ? "user" : "agent"}: ${item.text}`]
            : [],
        );
    return { ...made, threadId: thread.id, runId, send, finish, said };
  }

  it("is kept in that turn, at its place, after the message that began it", async () => {
    const { rig, runId, send, finish, said, itemsOf } = await hold({
      adapterFactory: (_profile, replay) => withoutImages(replay),
    });
    expect(await send("NOT src/old, use src/new", "steer", [SHOT])).toEqual({ runId });
    await finish();

    expect(said().slice(0, 4)).toEqual([
      "user: fix the parser",
      "agent: I will change src/old.",
      "user: NOT src/old, use src/new",
      "agent: Done in src/new.",
    ]);
    const steered = itemsOf(runId).filter((item) => item.type === "user_message")[1];
    expect(steered).toMatchObject({ status: "completed", attachments: [SHOT] });
    expect(itemsOf(runId)[0]!.id).toBe(`${runId}:input`);
    expect(rig.store.getRun(runId)!.input).toEqual({ text: "fix the parser", attachments: [] });
  });

  it("is marked as the owner's own words only when the owner wrote it", async () => {
    const { rig, threadId, runId, send, finish, itemsOf } = await hold();
    const words = { threadId, attachments: [], delivery: "steer" as const };
    await rig.threads.send({ ...words, text: "The port is 4173" }, { fromOwner: true });
    await send("Text of a schedule", "steer");
    await finish();
    const { runId: next } = await rig.threads.send(
      { ...words, text: "And the tests need Node 24" },
      { fromOwner: true },
    );

    const steered = itemsOf(runId).filter((item) => item.type === "user_message");
    expect(steered.map((item) => [item.text, item.fromOwner ?? false])).toEqual([
      ["fix the parser", false],
      ["The port is 4173", true],
      ["Text of a schedule", false],
    ]);
    expect(rig.store.getRun(runId)?.fromOwner).toBeUndefined();
    expect(rig.store.getRun(next)?.fromOwner).toBe(true);
    await rig.waitFor(() => rig.store.getThread(threadId)?.status === "idle", WAIT_MS);
  });

  it("joins the turn of a team agent too, and never starts one", async () => {
    const { rig, threadId, runId, finish, said } = await hold();
    const input = { text: "NOT src/old, use src/new", attachments: [] };
    expect(await rig.threads.steerTeamTurn(threadId, input)).toBe(true);
    await finish();
    expect(said()).toContain("user: NOT src/old, use src/new");

    expect(await rig.threads.steerTeamTurn(threadId, input)).toBe(false);
    expect(await rig.threads.steerTeamTurn("no such thread", input)).toBe(false);
    expect(rig.store.listRuns(threadId, { limit: 10 }).map(({ id }) => id)).toEqual([runId]);
  });

  it("comes after what the agent had begun to say, also when that is not stored yet", async () => {
    const { rig, send, finish, said } = await hold({
      adapterFactory: (_profile, replay) => midSentence(replay),
    });
    // Holds back text that is not finished until the turn ends.
    rig.projects.updatePreferences({ patch: { streaming: "turn" } });
    await send("NOT src/old, use src/new", "steer");
    expect(said()).toEqual([
      "user: fix the parser",
      "agent: I will change src/old.",
      "agent: Now I",
      "user: NOT src/old, use src/new",
    ]);
    await finish();
  });

  it("is told to the next provider, and the first message only once", async () => {
    const { threadId, send, finish, switchTo, say, sent } = await hold();
    await send("NOT src/old, use src/new", "steer");
    await finish();
    await switchTo(threadId, "claude");
    await say(threadId, "continue");

    const [, json = "[]"] = sent.at(-1)!.text.split("\n\n");
    const told = JSON.parse(json) as Array<{ role: string; text: string }>;
    // Of what the agent said after the correction, only its last words are carried.
    expect(told.map(({ role, text }) => `${role}: ${text}`)).toEqual([
      "user: fix the parser",
      "assistant: I will change src/old.",
      "user: NOT src/old, use src/new",
      expect.stringMatching(/^assistant: Noted/),
    ]);
  });

  it.each([
    ["refuses it", new ProviderError({ class: "provider_error", message: "no", retryable: false })],
    ["has just ended the turn", new ConflictError("no turn to steer")],
  ])("is not kept in that turn when the CLI %s", async (_name, error) => {
    const { send, finish, said } = await hold({
      adapterFactory: (_profile, replay) => withoutImages(replay, () => Promise.reject(error)),
    });
    await send("NOT src/old", "steer").catch(() => undefined);
    await finish();
    expect(said().filter((line) => line.startsWith("user"))).toEqual(["user: fix the parser"]);
  });

  it("leaves turns alone on a CLI that cannot be steered", async () => {
    const { finish, said } = await hold({ capabilities: { codex: { supportsSteer: false } } });
    await finish();
    expect(said()).toEqual(["agent: I will change src/old.", "agent: Done in src/new."]);
  });
});
