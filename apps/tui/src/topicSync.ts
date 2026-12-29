import {
  applyAutomationEvent,
  applyCouncilEvent,
  applyShellEvent,
  applyTeamEvent,
  applyThreadEvent,
  AutomationEventSchema,
  AutomationSnapshotSchema,
  CouncilEventSchema,
  CouncilSnapshotSchema,
  ShellEventSchema,
  ShellSnapshotSchema,
  TeamEventSchema,
  TeamSnapshotSchema,
  ThreadEventSchema,
  ThreadSnapshotSchema,
  type ShellSnapshot,
  type TeamSnapshot,
  type ThreadSnapshot,
} from "@chorus/core";

import type { UrielClient } from "@/client/urielClient.js";
import type { ApprovalItem } from "@/ui/projections.js";
import type { TuiState } from "@/ui/viewState.js";

export interface StreamSyncHandle {
  startSubscriptions(): void;
  stopSubscriptions(): void;
}

/** Subscribes to shell, automation, active thread, and active team topics on the Uriel client. */
export function createStreamSync(
  client: UrielClient,
  setState: (updater: (prev: TuiState) => TuiState) => void,
): StreamSyncHandle {
  const rootUnsubs: Array<() => void> = [];
  const threadSubs = new Map<string, () => void>();
  const teamSubs = new Map<string, () => void>();

  function syncDynamicTopics(shell: ShellSnapshot): void {
    const activeThreadIds = new Set(
      shell.threads
        .filter((t) => t.status === "waiting" || t.status === "running" || t.status === "starting")
        .map((t) => t.id),
    );
    for (const [id, unsub] of threadSubs) {
      if (!activeThreadIds.has(id)) {
        unsub();
        threadSubs.delete(id);
      }
    }
    for (const threadId of activeThreadIds) {
      if (threadSubs.has(threadId)) continue;
      const unsub = client.subscribe(
        { kind: "thread", threadId },
        {
          onSnapshot: (raw) => {
            const parsed = ThreadSnapshotSchema.safeParse(raw);
            if (!parsed.success) return;
            setState((prev) => ({
              ...prev,
              threadsById: { ...prev.threadsById, [threadId]: parsed.data },
            }));
          },
          onEvent: (raw) => {
            const parsed = ThreadEventSchema.safeParse(raw);
            if (!parsed.success) return;
            setState((prev) => {
              const current: ThreadSnapshot | undefined = prev.threadsById[threadId];
              if (current === undefined) return prev;
              const next = applyThreadEvent(current, parsed.data);
              if (next === null) {
                const rest = { ...prev.threadsById };
                delete rest[threadId];
                return { ...prev, threadsById: rest };
              }
              return { ...prev, threadsById: { ...prev.threadsById, [threadId]: next } };
            });
          },
        },
      );
      threadSubs.set(threadId, unsub);
    }

    const activeRunIds = new Set(shell.teamRuns.slice(0, 3).map((r) => r.id));
    for (const [runId, unsub] of teamSubs) {
      if (!activeRunIds.has(runId)) {
        unsub();
        teamSubs.delete(runId);
      }
    }
    for (const runId of activeRunIds) {
      if (teamSubs.has(runId)) continue;
      const unsub = client.subscribe(
        { kind: "team", runId },
        {
          onSnapshot: (raw) => {
            const parsed = TeamSnapshotSchema.safeParse(raw);
            if (!parsed.success) return;
            setState((prev) => ({
              ...prev,
              teamsById: { ...prev.teamsById, [runId]: parsed.data },
            }));
          },
          onEvent: (raw) => {
            const parsed = TeamEventSchema.safeParse(raw);
            if (!parsed.success) return;
            setState((prev) => {
              const current: TeamSnapshot | undefined = prev.teamsById[runId];
              if (current === undefined) return prev;
              return {
                ...prev,
                teamsById: { ...prev.teamsById, [runId]: applyTeamEvent(current, parsed.data) },
              };
            });
          },
        },
      );
      teamSubs.set(runId, unsub);
    }
  }

  return {
    startSubscriptions(): void {
      rootUnsubs.push(
        client.subscribe(
          { kind: "shell" },
          {
            onSnapshot: (raw) => {
              const parsed = ShellSnapshotSchema.safeParse(raw);
              if (!parsed.success) return;
              setState((prev) => ({ ...prev, shell: parsed.data }));
              syncDynamicTopics(parsed.data);
            },
            onEvent: (raw) => {
              const councilSnap = CouncilSnapshotSchema.safeParse(raw);
              if (councilSnap.success) {
                setState((prev) => ({ ...prev, council: councilSnap.data.council }));
                return;
              }
              const councilEv = CouncilEventSchema.safeParse(raw);
              if (councilEv.success) {
                setState((prev) => ({
                  ...prev,
                  council: applyCouncilEvent(prev.council, councilEv.data),
                }));
                return;
              }
              const parsed = ShellEventSchema.safeParse(raw);
              if (!parsed.success) return;
              let updatedShell: ShellSnapshot | null = null;
              setState((prev) => {
                const nextShell = applyShellEvent(prev.shell, parsed.data);
                updatedShell = nextShell;
                return { ...prev, shell: nextShell };
              });
              if (updatedShell !== null) syncDynamicTopics(updatedShell);
            },
          },
        ),
      );

      rootUnsubs.push(
        client.subscribe(
          { kind: "automation" },
          {
            onSnapshot: (raw) => {
              const parsed = AutomationSnapshotSchema.safeParse(raw);
              if (!parsed.success) return;
              setState((prev) => ({ ...prev, automation: parsed.data }));
            },
            onEvent: (raw) => {
              const parsed = AutomationEventSchema.safeParse(raw);
              if (!parsed.success) return;
              setState((prev) =>
                prev.automation === null
                  ? prev
                  : { ...prev, automation: applyAutomationEvent(prev.automation, parsed.data) },
              );
            },
          },
        ),
      );
    },

    stopSubscriptions(): void {
      for (const unsub of rootUnsubs.splice(0)) unsub();
      for (const unsub of threadSubs.values()) unsub();
      threadSubs.clear();
      for (const unsub of teamSubs.values()) unsub();
      teamSubs.clear();
    },
  };
}

/** Dispatches allow/deny RPC calls for the selected Needs You approval item. */
export async function resolveApprovalAction(
  client: UrielClient,
  item: ApprovalItem,
  allow: boolean,
): Promise<string> {
  switch (item.kind) {
    case "thread_request": {
      if (allow && item.isDeliberate) {
        return "This leaves the project or the sandbox. Open the conversation to allow it.";
      }
      const optionId = allow ? item.allowOptionId : item.denyOptionId;
      await client.request("threads.respond", {
        threadId: item.threadId,
        requestId: item.requestId,
        decision:
          optionId !== null
            ? { type: "option", optionId }
            : allow
              ? { type: "answers", answers: {} }
              : { type: "decline" },
      });
      break;
    }
    case "waiting_thread":
      return `Open prompt pending for ${item.title}`;
    case "team_plan":
      if (allow) {
        await client.request("teams.approvePlan", { runId: item.runId });
      } else {
        await client.request("teams.rejectPlan", {
          runId: item.runId,
          feedback: "Rejected from Uriel TUI",
        });
      }
      break;
    case "team_final":
      if (allow) {
        await client.request("teams.finish", { runId: item.runId, action: "merge" });
      } else {
        await client.request("teams.feedback", {
          runId: item.runId,
          text: "Requested revisions from Uriel TUI",
        });
      }
      break;
    case "human_question":
      await client.request("humanQueue.answer", {
        questionId: item.questionId,
        answer: allow ? item.allowAnswer : "Reject",
      });
      break;
  }
  return `${allow ? "Allowed" : "Denied"}: ${item.title}`;
}
