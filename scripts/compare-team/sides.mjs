import { join } from "node:path";

import { core } from "./core.mjs";
import { CompareError, StoppedError } from "./errors.mjs";
import { createCopy, foldIntoFirstCommit, treeOf, treeOfCheckout } from "./git-trees.mjs";
import { createWorkFolder, gradeTree, removeWorkFolder, runSetup, describe } from "./grading.mjs";
import { runShellCommand } from "./shell-command.mjs";
import { itemsOfThread, startUriel } from "./uriel-app.mjs";

/** An escalated task may still be followed by a task that is about to start. */
const STUCK_MS = 5_000;
const STOP_MS = 20_000;
const TEAM_ENDS = new Set(["completed", "failed", "cancelled", "awaiting_final_approval"]);
const RUN_ENDS = new Set(["completed", "failed", "interrupted"]);
const THREAD_BUSY = new Set(["starting", "running"]);
const ITEM_BUSY = new Set(["pending", "running"]);
const CLOSED_TASKS = new Set(["merged", "skipped"]);
const NO_ERROR = { outsideError: null, quotaSpent: false };
/** Team agents are told the same; the check can only count work that somebody finished. */
const ALONE =
  "Nobody can answer questions while you work: decide for yourself and finish the work.";

/**
 * Lets one side do the task in a fresh copy with a Uriel of its own, then grades what it delivered.
 *
 * @returns {Promise<object>} a `SideRecord`
 */
export async function runSide(run, side, task) {
  const { plan, env, signal } = run;
  const dir = createWorkFolder();
  try {
    const copy = join(dir, "project");
    createCopy(task.repo, run.commits[task.id].base, copy);
    const setup = await runSetup(task, {
      cwd: copy,
      env,
      signal,
      minutes: plan.minutesPerCheck,
    });
    if (!setup.passed) throw new CompareError(describe(`${task.id}: the setup failed`, setup));
    foldIntoFirstCommit(copy);

    const uriel = await startUriel({
      dir,
      env,
      ...(run.dryRun === null ? {} : { replayScenarios: run.dryRun.scenarios(task, side) }),
    });
    let work;
    try {
      work = await workInUriel(run, side, task, { uriel, copy });
    } finally {
      await uriel.close();
    }
    const { tree, ...record } = work;
    if (tree === null) return { ...record, solved: false };
    const { solved, detail } = await gradeTree({
      repo: copy,
      tree,
      task,
      reference: run.commits[task.id].reference,
      hiddenDir: run.experiment.hiddenDir(task.id),
      plan,
      env,
      signal,
    });
    return { ...record, solved, detail: solved ? null : detail };
  } finally {
    removeWorkFolder(dir);
  }
}

async function workInUriel(run, side, task, { uriel, copy }) {
  const { plan, signal } = run;
  await uriel.rpc("preferences.update", {
    patch: { playbookMode: "off", leanTeamAgents: false, customPrices: plan.prices },
  });
  await prepareAccounts(uriel, plan);
  const project = await uriel.rpc("projects.add", { path: copy, name: "project" });
  await uriel.rpc("projects.update", {
    projectId: project.id,
    patch: { defaultMode: "full", checkCommand: task.projectCheck },
  });
  const threads = new Map();
  const accounts = new Map();
  const stopFollowing = uriel.follow({ kind: "shell" }, (frame) => {
    const isAll = frame.t === "snap";
    for (const thread of isAll ? frame.data.threads : [frame.event?.thread ?? []].flat()) {
      threads.set(thread.id, thread);
    }
    for (const entry of isAll ? frame.data.providers : [frame.event?.entry ?? []].flat()) {
      accounts.set(entry.profile.id, entry);
    }
  });

  const startedAt = Date.now();
  const deadline = startedAt + plan.minutesPerSide * 60_000;
  const context = { run, task, uriel, copy, project, threads, accounts, deadline, signal };
  const ending = side === "team" ? await workAsTeam(context) : await workAlone(context);
  const minutes = (Date.now() - startedAt) / 60_000;

  await waitForStops(threads);
  stopFollowing();
  const history = await uriel.rpc("usage.history", { range: "24h" });
  return {
    followUp: false,
    heldForOwner: [],
    ...ending,
    audit: await auditThreads(uriel, [...threads.keys()], run.audit),
    usage: core.usageOfSide(history.byModel, plan.prices),
    minutes,
  };
}

/** A turn that was cut off is counted as soon as it has ended, so its tokens are not lost. */
async function waitForStops(threads) {
  const isBusy = () => [...threads.values()].some(({ status }) => THREAD_BUSY.has(status));
  for (const giveUpAt = Date.now() + STOP_MS; isBusy() && Date.now() < giveUpAt;) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Registers the plan's accounts and reads which models each account the group uses can run. */
export async function prepareAccounts(uriel, plan) {
  for (const profile of plan.profiles) await uriel.rpc("providers.saveProfile", { profile });
  const profileIds = new Set(core.teamModels(plan.group).map((model) => model.profileId));
  return Promise.all(
    [...profileIds].map((profileId) => uriel.rpc("providers.probe", { profileId })),
  );
}

async function workAsTeam(context) {
  const { run, task, uriel, copy, project, threads, accounts } = context;
  const { group } = run.plan;
  const created = await uriel.rpc("teams.create", {
    projectId: project.id,
    goal: run.goalOf(task),
    options: {
      ...core.compileGroup(group),
      requirePlanApproval: false,
      requireFinalApproval: false,
      checkCommand: task.projectCheck,
    },
  });
  let team = created;
  const tasks = new Map();
  const isStuck = () => core.isTeamStuck([...tasks.values()]);
  const reason = await waitFor(context, { kind: "team", runId: created.id }, (frame, state) => {
    if (frame?.t === "snap") {
      team = frame.data.run;
      for (const item of frame.data.tasks) tasks.set(item.id, item);
    } else if (frame?.event?.run) team = frame.event.run;
    else if (frame?.event?.task) tasks.set(frame.event.task.id, frame.event.task);
    if (TEAM_ENDS.has(team.status)) return "ended";
    return state.lasts(isStuck(), STUCK_MS) ? "stuck" : null;
  });
  if (reason !== "ended") await uriel.rpc("teams.cancel", { runId: team.id });

  const heldForOwner = team.heldForOwner ?? [];
  const isDelivered =
    reason === "ended" && ["completed", "awaiting_final_approval"].includes(team.status);
  if (isDelivered) {
    return delivered(() => treeOf(copy, `refs/heads/${team.integrationBranch}`), { heldForOwner });
  }
  const open = [...tasks.values()].filter(({ status }) => !CLOSED_TASKS.has(status));
  const openIds = new Set(open.map((item) => item.planned.id));
  // The run's own failure does not tell: Uriel files a broken plan under the provider as well.
  const failures = [...threads.values()]
    .filter(({ team: seat }) => seat !== null && (seat.taskId === null || openIds.has(seat.taskId)))
    .map((thread) => thread.lastError);
  const detail =
    team.failure?.message ?? (open.flatMap((item) => item.escalation ?? []).join("\n") || null);
  const outside = open.some(core.isOutOfQuota)
    ? {
        outsideError: core.quotaStops(group, [...accounts.values()]).join("; ") || detail,
        quotaSpent: true,
      }
    : core.outsideEnding(failures);
  return {
    ended: reason === "ended" ? "failed" : reason === "stuck" ? "escalated" : "time_limit",
    detail,
    ...outside,
    heldForOwner,
    tree: null,
  };
}

async function workAlone(context) {
  const { run, task, uriel, copy, project } = context;
  const { ref } =
    run.plan.group.members.find((member) => member.seats.includes("lead")) ??
    run.plan.group.members[0];
  const { profileId, ...model } = ref;
  const check =
    task.projectCheck === null
      ? []
      : [`Before you finish, run this check and make it pass: ${task.projectCheck}`];
  const thread = await uriel.rpc("threads.create", {
    projectId: project.id,
    profileId,
    model,
    mode: "full",
    worktree: null,
    message: { text: [run.goalOf(task), ...check, ALONE].join("\n\n"), attachments: [] },
  });
  const first = await waitForTurn(context, thread.id, 1);
  if (first !== null) return first;

  let followUp = false;
  if (task.projectCheck !== null) {
    const checked = await runShellCommand(task.projectCheck, {
      cwd: copy,
      env: run.env,
      signal: context.signal,
      minutes: run.plan.minutesPerCheck,
    });
    if (!checked.passed && Date.now() < context.deadline) {
      followUp = true;
      const text = `The project check still fails. Repair it.\n\n${task.projectCheck}\n\n${checked.tail}`;
      await uriel.rpc("threads.send", {
        threadId: thread.id,
        text,
        attachments: [],
        delivery: "queue",
      });
      const second = await waitForTurn(context, thread.id, 2);
      if (second !== null) return { ...second, followUp };
    }
  }
  return delivered(() => treeOfCheckout(copy), { followUp });
}

/** An agent can also break the project's Git data; then there is nothing to grade. */
function delivered(readTree, more) {
  try {
    return { ended: "delivered", detail: null, ...NO_ERROR, tree: readTree(), ...more };
  } catch (error) {
    return failed(`The work could not be read: ${error.message}`, more);
  }
}

/** Waits until the thread has done `turns` turns; gives how it ended when that was no delivery. */
async function waitForTurn(context, threadId, turns) {
  let thread = null;
  const runs = new Map();
  const items = new Map();
  const isQuiet = () => {
    const all = [...runs.values()];
    const hasAgentAtWork = [...items.values()].some(
      (item) => item.type === "subagent" && ITEM_BUSY.has(item.status),
    );
    return (
      all.length >= turns &&
      all.every(({ status }) => RUN_ENDS.has(status)) &&
      !THREAD_BUSY.has(thread.status) &&
      !hasAgentAtWork
    );
  };
  const reason = await waitFor(context, { kind: "thread", threadId }, (frame, state) => {
    if (frame?.t === "snap") {
      thread = frame.data.thread;
      for (const turn of frame.data.runs) runs.set(turn.id, turn);
      for (const { item } of frame.data.items) items.set(item.id, item);
    } else if (frame?.event?.thread) thread = frame.event.thread;
    else if (frame?.event?.run) runs.set(frame.event.run.id, frame.event.run);
    else if (frame?.event?.item) items.set(frame.event.item.id, frame.event.item);
    if (thread?.status === "waiting") return "asked";
    const quietMs = Date.now() >= context.deadline ? 0 : context.run.quietMs;
    return state.lasts(isQuiet(), quietMs) ? "ended" : null;
  });
  if (reason !== "ended") await context.uriel.rpc("threads.interrupt", { threadId });
  if (reason === "asked") return failed("It asked a question.", { ended: "asked_for_help" });
  const outside = core.outsideEnding([thread?.lastError ?? null]);
  if (reason === "time") {
    return failed("It ran out of time.", { ended: "time_limit", ...outside });
  }
  const last = [...runs.values()].sort((a, b) => b.ordinal - a.ordinal)[0];
  if (last.status === "completed") return null;
  return failed(last.failure?.message ?? `The turn was ${last.status}.`, outside);
}

function failed(detail, more = {}) {
  return { ended: "failed", detail, ...NO_ERROR, tree: null, ...more };
}

/**
 * Follows a topic until `read` gives a reason to stop, or "time" at the deadline. `read` is called
 * for each frame and, without one, once a second; `state.lasts` says whether something has been true
 * for a while.
 */
function waitFor({ uriel, deadline, signal }, topic, read) {
  let since = null;
  const state = {
    lasts: (isTrue, ms) => {
      if (!isTrue) since = null;
      else since ??= Date.now();
      return since !== null && Date.now() - since >= ms;
    },
  };
  return new Promise((resolve, reject) => {
    let isDone = false;
    const finish = (settle, value) => {
      if (isDone) return;
      isDone = true;
      clearInterval(timer);
      signal?.removeEventListener("abort", stop);
      stopFollowing();
      settle(value);
    };
    const stop = () => finish(reject, new StoppedError());
    const look = (frame) => {
      if (isDone) return;
      try {
        const reason = read(frame, state) ?? (Date.now() >= deadline ? "time" : null);
        if (reason !== null) finish(resolve, reason);
      } catch (error) {
        finish(reject, error);
      }
    };
    const timer = setInterval(() => look(null), 1000);
    const stopFollowing = uriel.follow(topic, look, (error) => finish(reject, error));
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
  });
}

async function auditThreads(uriel, threadIds, target) {
  const findings = [];
  for (const threadId of threadIds) {
    try {
      findings.push(...core.auditItems(await itemsOfThread(uriel, threadId), target));
    } catch (error) {
      findings.push({ kind: "noted", what: `A transcript could not be read: ${error.message}` });
    }
  }
  return findings;
}
