import {
  AutomationEventSchema,
  AutomationSnapshotSchema,
  applyAutomationEvent,
  PreferencesSchema,
  ShellEventSchema,
  ShellSnapshotSchema,
  TeamEventSchema,
  TeamSnapshotSchema,
  ThreadEventSchema,
  ThreadSnapshotSchema,
  applyShellEvent,
  applyTeamEvent,
  applyThreadEvent,
  type TeamSnapshot,
  type ThreadSnapshot,
} from "@chorus/core";

import type { RpcClient } from "@/lib/rpc/createRpcClient";

import { createTopicStore, type TopicStore } from "./createTopicStore";

export function createTopicStores(client: RpcClient) {
  const shell = createTopicStore(
    client,
    { kind: "shell" },
    {
      snapshot: ShellSnapshotSchema,
      event: ShellEventSchema,
      apply: applyShellEvent,
    },
  );
  const threads = new Map<string, TopicStore<ThreadSnapshot>>();
  const teams = new Map<string, TopicStore<TeamSnapshot>>();
  const automation = createTopicStore(
    client,
    { kind: "automation" },
    {
      snapshot: AutomationSnapshotSchema,
      event: AutomationEventSchema,
      apply: applyAutomationEvent,
    },
  );

  const preferences = createTopicStore(
    client,
    { kind: "preferences" },
    { snapshot: PreferencesSchema, event: PreferencesSchema, apply: (_data, next) => next },
  );

  return {
    shell,
    automation,
    preferences,
    thread(threadId: string) {
      let store = threads.get(threadId);
      if (store === undefined) {
        store = createTopicStore(
          client,
          { kind: "thread", threadId },
          {
            snapshot: ThreadSnapshotSchema,
            event: ThreadEventSchema,
            apply: applyThreadEvent,
          },
        );
        threads.set(threadId, store);
      }
      return store;
    },
    team(runId: string) {
      let store = teams.get(runId);
      if (store === undefined) {
        store = createTopicStore(
          client,
          { kind: "team", runId },
          {
            snapshot: TeamSnapshotSchema,
            event: TeamEventSchema,
            apply: applyTeamEvent,
          },
        );
        teams.set(runId, store);
      }
      return store;
    },
  };
}
