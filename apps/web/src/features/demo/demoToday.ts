import {
  RpcMethods,
  ThreadSchema,
  type Run,
  type ShellSnapshot,
  type TeamRun,
  type TeamSnapshot,
  type ThreadSnapshot,
} from "@chorus/core";

export interface DemoTodayState {
  shell: ShellSnapshot;
  threads: Map<string, ThreadSnapshot>;
  teams: TeamSnapshot[];
}

/**
 * The calls Today and the council room make to start work, so `?demo` can run them: a thread with
 * its first message, a team run, and writing a drafted file. No agent runs in the demo; what is
 * created is only what the pages need to open it. Returns undefined for other methods.
 */
export function demoTodayCall(
  method: string,
  args: Record<string, unknown>,
  state: DemoTodayState,
  now = Date.now(),
): unknown {
  switch (method) {
    case "threads.create":
      return createThread(args, state, now);
    case "teams.create":
      return createTeamRun(args, state, now);
    case "files.write":
      return RpcMethods["files.write"].params.safeParse(args).success
        ? { ok: true, mtimeMs: now }
        : undefined;
    default:
      return undefined;
  }
}

function createThread(args: Record<string, unknown>, state: DemoTodayState, now: number) {
  const parsed = RpcMethods["threads.create"].params.safeParse(args);
  if (!parsed.success) return undefined;
  const { projectId, profileId, model, mode, title, message } = parsed.data;
  const id = `demo-thread-${state.threads.size + 1}`;
  const at = new Date(now).toISOString();
  const label = state.shell.providers.find((entry) => entry.profile.id === profileId)?.profile
    .label;
  const run: Run | null =
    message === undefined
      ? null
      : {
          id: `${id}-run-1`,
          threadId: id,
          ordinal: 1,
          status: "completed",
          input: message,
          model,
          mode,
          checkpointRef: `${id}/run-1`,
          failure: null,
          tokens: { inputTokens: 0, outputTokens: 0 },
          queuedAt: at,
          startedAt: at,
          endedAt: at,
        };
  const thread = ThreadSchema.parse({
    id,
    projectId,
    title: title ?? "",
    profileId,
    model,
    mode,
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    scratch: projectId === null,
    scratchDir: null,
    lifecycle: "active",
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: run?.id ?? null,
    createdAt: at,
    updatedAt: at,
  });
  state.shell.threads.push(thread);
  state.threads.set(id, {
    thread,
    runs: run === null ? [] : [run],
    items:
      run === null || message === undefined
        ? []
        : [
            {
              runId: run.id,
              item: {
                id: `${id}-u1`,
                type: "user_message",
                status: "completed",
                text: message.text,
                attachments: message.attachments,
              },
            },
            {
              runId: run.id,
              item: {
                id: `${id}-a1`,
                type: "assistant_message",
                status: "completed",
                streaming: false,
                text: `This is the demo, so no agent ran. In the app, ${label ?? "the agent"} would start on this now.`,
              },
            },
          ],
    requests: [],
    hasOlder: false,
  });
  return thread;
}

function createTeamRun(args: Record<string, unknown>, state: DemoTodayState, now: number) {
  const parsed = RpcMethods["teams.create"].params.safeParse(args);
  const base = state.teams[0]?.run.options;
  if (!parsed.success || base === undefined) return undefined;
  const at = new Date(now).toISOString();
  const run: TeamRun = {
    id: `demo-run-${state.teams.length + 1}`,
    projectId: parsed.data.projectId,
    goal: parsed.data.goal,
    status: "planning",
    options: { ...base, ...parsed.data.options },
    plan: null,
    feedback: [],
    conductorThreadId: null,
    baseRef: null,
    baseBranch: null,
    integrationBranch: null,
    summary: null,
    failure: null,
    createdAt: at,
    updatedAt: at,
  };
  state.shell.teamRuns.push(run);
  state.teams.push({ run, tasks: [], messages: [] });
  return run;
}
