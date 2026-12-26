import {
  ValidationError,
  type OpenSessionOptions,
  type ProviderAdapter,
  type ProviderCapabilities,
  type ProviderProfile,
  type Run,
  type Thread,
  type TurnItem,
} from "@chorus/core";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";
import { createRepo, createTempDir } from "@tests/support/gitRepo.js";

import { createThreadTestRig, type ThreadTestRig } from "./threadTestRig.js";

/** Long enough for a PC that is busy with other work. */
const WAIT_MS = 30_000;

/** One turn as a provider session received it. */
export interface SentTurn {
  profileId: string;
  resume: OpenSessionOptions["resume"];
  text: string;
}

export interface ConversationRigOptions {
  scenarios?: ReplayScenario[];
  /** What a profile's adapter says it can do, on top of what the simulator can. */
  capabilities?: Record<string, Partial<ProviderCapabilities>>;
  adapterFactory?: (profile: ProviderProfile, replay: ProviderAdapter) => ProviderAdapter;
  /** Works in a git repository, so every turn takes a checkpoint. */
  inGit?: boolean;
}

export interface ConversationRig {
  rig: ThreadTestRig;
  /** The project's folder. */
  dir: string;
  projectId: string;
  /** Every turn that reached a provider session, oldest first. */
  sent: SentTurn[];
  start(profileId: string, text: string, projectId?: string | null): Promise<Thread>;
  /** Sends a message and waits until its run and the thread have settled. */
  say(threadId: string, text: string): Promise<Run>;
  switchTo(threadId: string, profileId: string): Promise<void>;
  /** The next message is refused by the provider session instead of starting a turn. */
  refuseNext(): void;
  itemsOf(runId: string): TurnItem[];
  notices(runId: string): string[];
}

/** The real thread service over simulated providers that write down what each session is told. */
export async function createConversationRig(
  options: ConversationRigOptions = {},
): Promise<ConversationRig> {
  const sent: SentTurn[] = [];
  const refusal = { next: false };
  const rig = createThreadTestRig({
    replay: options.scenarios === undefined ? {} : { scenarios: options.scenarios },
    adapterFactory: (profile, replay) => {
      const inner = options.adapterFactory?.(profile, replay) ?? replay;
      return recording(profile.id, inner, options.capabilities?.[profile.id] ?? {}, {
        sent,
        refusal,
      });
    },
  });
  const dir = options.inGit === true ? createRepo().dir : createTempDir("chorus-proj-");
  const project = await rig.projects.addProject({ path: dir });

  const settled = (threadId: string) =>
    rig.waitFor(() => {
      const thread = rig.store.getThread(threadId);
      return thread !== null && ["idle", "stopped", "error"].includes(thread.status);
    }, WAIT_MS);
  const ended = async (threadId: string, runId: string): Promise<Run> => {
    await rig.waitFor(() => (rig.store.getRun(runId)?.endedAt ?? null) !== null, WAIT_MS);
    await settled(threadId);
    return rig.store.getRun(runId)!;
  };
  const say = async (threadId: string, text: string): Promise<Run> => {
    const { runId } = await rig.threads.send({
      threadId,
      text,
      attachments: [],
      delivery: "queue",
    });
    return ended(threadId, runId);
  };
  const itemsOf = (runId: string) => rig.store.listItems([runId]).map(({ item }) => item);

  return {
    rig,
    dir,
    projectId: project.id,
    sent,
    say,
    refuseNext: () => {
      refusal.next = true;
    },
    itemsOf,
    start: async (profileId, text, projectId = project.id) => {
      const thread = await rig.threads.create({
        projectId,
        profileId,
        model: { model: "replay-fast" },
        mode: "full",
        worktree: null,
      });
      await say(thread.id, text);
      return rig.store.getThread(thread.id)!;
    },
    switchTo: async (threadId, profileId) => {
      await rig.threads.update({ threadId, patch: { profileId, model: { model: "replay-fast" } } });
    },
    notices: (runId) =>
      itemsOf(runId).flatMap((item) => (item.type === "notice" ? [item.text] : [])),
  };
}

function recording(
  profileId: string,
  inner: ProviderAdapter,
  extra: Partial<ProviderCapabilities>,
  { sent, refusal }: { sent: SentTurn[]; refusal: { next: boolean } },
): ProviderAdapter {
  return {
    profile: inner.profile,
    capabilities: () => ({ ...inner.capabilities(), ...extra }),
    probe: () => inner.probe(),
    readQuota: () => inner.readQuota(),
    open: async (options) => {
      const session = await inner.open(options);
      const startTurn = session.startTurn.bind(session);
      session.startTurn = async (input) => {
        if (refusal.next) {
          refusal.next = false;
          throw new ValidationError("This message was refused");
        }
        await startTurn(input);
        sent.push({ profileId, resume: options.resume, text: input.text });
      };
      return Object.defineProperty(session, "capabilities", {
        value: { ...session.capabilities, ...extra },
      });
    },
  };
}
