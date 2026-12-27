import { afterEach, describe, expect, it, vi } from "vitest";

import { OwnerMessages } from "@/domain/teams/ownerMessages.js";
import { TeamPersistence } from "@/domain/teams/teamPersistence.js";
import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { getLogger } from "@/lib/logger.js";
import { aTeamRun } from "@tests/support/entities.js";
import { removeTempDirs } from "@tests/support/gitRepo.js";

import { createConversationRig, type ConversationRig } from "./conversationRig.js";

vi.setConfig({ testTimeout: 60_000 });

const WAIT_MS = 30_000;
const RUN = "run-1";
const ASKED: ReplayScenario = {
  id: "asked",
  title: "Answers when the owner has",
  match: "^Which port",
  steps: [
    {
      type: "question",
      title: "Go on?",
      questions: [
        { id: "go", prompt: "Go on?", choices: ["yes"], multiSelect: false, allowFreeText: false },
      ],
    },
    { type: "text", text: "4317" },
  ],
};
const WORK: ReplayScenario = {
  id: "work",
  title: "Works",
  match: ".",
  steps: [{ type: "text", text: "Done." }],
};

describe("a team turn that waits behind the answer to a teammate's question", () => {
  const rigs: ConversationRig[] = [];

  afterEach(async () => {
    for (const { rig } of rigs.splice(0)) await rig.close();
    removeTempDirs();
  });

  it.each([true, false])(
    "holds what the owner said meanwhile (its CLI takes words in the middle of a turn: %s)",
    async (supportsSteer) => {
      const made = await createConversationRig({
        scenarios: [ASKED, WORK],
        capabilities: { replay: { supportsSteer } },
      });
      rigs.push(made);
      const { rig, projectId, sent } = made;
      rig.unitOfWork.run((tx) => tx.putTeamRun(aTeamRun({ id: RUN, projectId })));
      const thread = rig.threads.createTeamThread({
        projectId,
        profileId: "replay",
        model: { model: "replay-fast" },
        mode: "full",
        title: "Worker: Alpha",
        worktree: null,
        team: { runId: RUN, taskId: "alpha", role: "worker" },
      });
      const owner = new OwnerMessages({
        store: rig.store,
        persistence: new TeamPersistence(rig.store, rig.unitOfWork),
        threads: rig.threads,
        logger: getLogger("test"),
      });
      const threads = owner.tellBeforeTurns(rig.threads);
      const asked = () => rig.store.listRequests(thread.id, { status: "open" })[0];

      owner.post(RUN, "all", "Early: use tabs");
      const answer = threads.runTeamTurn(
        thread.id,
        { text: "Which port?", attachments: [] },
        { withoutOwnerMessages: true },
      );
      await rig.waitFor(() => asked() !== undefined, WAIT_MS);
      const work = threads.runTeamTurn(thread.id, { text: "Do it.", attachments: [] });
      owner.post(RUN, "all", "Meanwhile: no emojis");
      await rig.threads.respond({
        threadId: thread.id,
        requestId: asked()!.request.id,
        decision: { type: "answers", answers: { go: "yes" } },
      });
      expect((await answer).finalText).toBe("4317");
      const { runId, status } = await work;

      expect(status).toBe("completed");
      expect(sent.map(({ text }) => text)).toEqual([
        "Which port?",
        expect.stringMatching(/^Do it\.[\s\S]*Early: use tabs[\s\S]*Meanwhile: no emojis/),
      ]);
      expect(sent[1]!.text.split("From the owner of this project")).toHaveLength(2);
      // The thread shows the owner the words the agent was sent.
      expect(rig.store.getRun(runId)!.input.text).toBe(sent[1]!.text);
      const said = rig.store.listTeamMessages(RUN, { limit: 10 });
      expect(said.map(({ deliveredTo }) => deliveredTo)).toEqual([[thread.id], [thread.id]]);
    },
  );
});
