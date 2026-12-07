import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";

import { ServerFrameSchema, TeamEventSchema, TeamSnapshotSchema } from "@chorus/core";
import WebSocket from "ws";

import { createChorusApp } from "../../dist/index.js";

const CANDIDATES = ["codex", "agy", "claude", "opencode"];
const MAX_USED_PERCENT = 95;
const DEADLINE_MS = 15 * 60 * 1000;
const MARKER = "chorus team live check";

const dataDir = await mkdtemp(join(tmpdir(), "chorus-team-smoke-"));
const repoDir = await mkdtemp(join(tmpdir(), "chorus-team-smoke-repo-"));
const sessionToken = randomBytes(32).toString("base64url");
let app = null;
let socket = null;
let nextId = 1;

function git(...args) {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf8", windowsHide: true }).trim();
}

function initRepo() {
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.name", "Chorus team smoke");
  git("config", "user.email", "chorus-team-smoke@example.invalid");
}

/** Prints the diagnostic and fails the script; never claims a pass it did not observe. */
function fail(reason, detail) {
  process.stderr.write(`${JSON.stringify({ ok: false, reason, ...detail }, null, 2)}\n`);
  process.exitCode = 1;
}

async function rpc(method, params) {
  const id = nextId++;
  const reply = new Promise((resolveReply, rejectReply) => {
    const listener = (raw) => {
      const frame = ServerFrameSchema.parse(JSON.parse(raw.toString()));
      if (frame.id !== id || (frame.t !== "res" && frame.t !== "err")) return;
      socket.off("message", listener);
      if (frame.t === "err") rejectReply(new Error(`${method} failed (${frame.error.code})`));
      else resolveReply(frame.result);
    };
    socket.on("message", listener);
  });
  socket.send(JSON.stringify({ t: "req", id, method, params }));
  return reply;
}

function usedPercentOf(quota) {
  return Math.max(0, ...(quota?.windows ?? []).map(({ usedPercent }) => usedPercent));
}

/** Introspects the candidates and keeps the first two distinct providers with headroom. */
async function pickProviders(profiles) {
  const probed = [];
  for (const profileId of CANDIDATES) {
    if (!profiles.includes(profileId)) continue;
    try {
      const entry = await rpc("providers.probe", { profileId });
      const { quota } = await rpc("providers.refreshQuota", { profileId });
      probed.push({
        profileId,
        kind: entry.profile.kind,
        flavor: entry.profile.flavor ?? null,
        installed: entry.status?.installed === true,
        signedIn: entry.status?.signedIn !== "no",
        plan: entry.capabilities.permissionModes.includes("plan"),
        usedPercent: usedPercentOf(quota),
        models: (entry.status?.models ?? []).map(({ id }) => id),
      });
    } catch (error) {
      probed.push({ profileId, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const identities = new Set();
  const usable = probed.filter((entry) => {
    if (entry.error !== undefined) return false;
    if (!entry.installed || !entry.signedIn || !entry.plan) return false;
    if (entry.models.length === 0) return false;
    if (entry.usedPercent >= MAX_USED_PERCENT) return false;
    const identity = entry.kind === "acp" ? `acp:${entry.flavor ?? "generic"}` : entry.kind;
    if (identities.has(identity)) return false;
    identities.add(identity);
    return entry.profileId !== "replay";
  });
  return { probed, usable };
}

function refFor(provider) {
  const model = provider.models[0];
  assert.ok(model, `Provider ${provider.profileId} listed no model for the team run`);
  return { profileId: provider.profileId, model };
}

/** Reads the reviewer's thread mode and worktree from its thread stream snapshot. */
async function readThread(threadId) {
  const subId = nextId++;
  return new Promise((resolveThread, rejectThread) => {
    const timer = setTimeout(() => {
      socket.off("message", listener);
      rejectThread(new Error(`Timed out reading thread ${threadId}`));
    }, 30_000);
    const listener = (raw) => {
      const frame = ServerFrameSchema.parse(JSON.parse(raw.toString()));
      if (frame.sub !== subId) return;
      if (frame.t === "subend") {
        clearTimeout(timer);
        socket.off("message", listener);
        rejectThread(new Error(`Thread stream ended: ${frame.reason}`));
        return;
      }
      if (frame.t !== "snap") return;
      clearTimeout(timer);
      socket.off("message", listener);
      resolveThread(frame.data);
    };
    socket.on("message", listener);
    socket.send(
      JSON.stringify({ t: "sub", id: subId, topic: { kind: "thread", threadId }, afterSeq: null }),
    );
  });
}

/** Waits for the run to reach final approval while mirroring its tasks and messages. */
async function waitForFinalApproval(runId) {
  const subId = nextId++;
  let run = null;
  let tasks = [];
  let messages = [];
  socket.send(
    JSON.stringify({
      t: "sub",
      id: subId,
      topic: { kind: "team", runId },
      afterSeq: null,
    }),
  );
  const deadline = Date.now() + DEADLINE_MS;
  return new Promise((resolveRun, rejectRun) => {
    const timer = setTimeout(() => {
      socket.off("message", listener);
      rejectRun(new Error(`Team run did not reach final approval within ${DEADLINE_MS}ms`));
    }, DEADLINE_MS);
    const settle = (settled) => {
      clearTimeout(timer);
      socket.off("message", listener);
      settled();
    };
    const listener = (raw) => {
      const frame = ServerFrameSchema.parse(JSON.parse(raw.toString()));
      if (frame.sub !== subId) return;
      if (frame.t === "snap") {
        const snap = TeamSnapshotSchema.parse(frame.data);
        run = snap.run;
        tasks = snap.tasks;
        messages = snap.messages;
      } else if (frame.t === "ev") {
        const event = TeamEventSchema.parse(frame.event);
        if (event.type === "team.upserted") run = event.run;
        if (event.type === "task.upserted") {
          tasks = [...tasks.filter((task) => task.id !== event.task.id), event.task];
        }
        if (event.type === "message.added") messages = [...messages, event.message];
      } else if (frame.t === "subend") {
        settle(() => rejectRun(new Error(`Team stream ended: ${frame.reason}`)));
        return;
      } else {
        return;
      }
      if (run === null) return;
      if (run.status === "awaiting_final_approval") {
        settle(() => resolveRun({ run, tasks, messages }));
        return;
      }
      if (run.status === "failed" || run.status === "cancelled") {
        settle(() =>
          rejectRun(new Error(`Team run ${run.status}: ${run.failure?.message ?? "no failure"}`)),
        );
        return;
      }
      const blocked = tasks.find((task) => task.status === "escalated" || task.status === "failed");
      if (blocked !== undefined) {
        settle(() =>
          rejectRun(
            new Error(
              `Task "${blocked.planned.id}" ${blocked.status}: ${blocked.escalation ?? "no reason"}`,
            ),
          ),
        );
        return;
      }
      if (Date.now() > deadline) {
        settle(() => rejectRun(new Error(`Team run still ${run.status} after the deadline`)));
      }
    };
    socket.on("message", listener);
  });
}

try {
  initRepo();
  await writeFile(join(repoDir, "README.md"), "# Team smoke workspace\n");
  git("add", "README.md");
  git("commit", "--quiet", "--message", "Initial workspace");

  const env = { ...process.env };
  for (const name of [
    "APP_SESSION_TOKEN",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "GOOGLE_API_KEY",
    "GEMINI_API_KEY",
  ]) {
    delete env[name];
  }

  app = createChorusApp({
    config: {
      env,
      dataDir,
      logLevel: "error",
      port: 0,
      host: "127.0.0.1",
      webDir: null,
      sessionToken,
      publicUrl: "http://127.0.0.1",
    },
    startBackgroundWork: false,
  });
  app.server.listen(0, "127.0.0.1");
  await new Promise((resolveListen) => app.server.once("listening", resolveListen));
  const address = app.server.address();
  assert.ok(address && typeof address !== "string");
  socket = new WebSocket(
    `ws://127.0.0.1:${address.port}/ws?token=${encodeURIComponent(sessionToken)}`,
    {
      handshakeTimeout: 5_000,
    },
  );
  await new Promise((resolveOpen, rejectOpen) => {
    socket.once("open", resolveOpen);
    socket.once("error", rejectOpen);
  });

  const shell = await new Promise((resolveShell, rejectShell) => {
    const subId = nextId++;
    const listener = (raw) => {
      const frame = ServerFrameSchema.parse(JSON.parse(raw.toString()));
      if (frame.t === "snap" && frame.sub === subId) {
        socket.off("message", listener);
        resolveShell(frame.data);
      }
    };
    socket.on("message", listener);
    socket.once("error", rejectShell);
    socket.send(JSON.stringify({ t: "sub", id: subId, topic: { kind: "shell" }, afterSeq: null }));
  });
  const profiles = shell.providers
    .filter(({ profile }) => profile.enabled)
    .map(({ profile }) => profile.id);

  const { probed, usable } = await pickProviders(profiles);
  if (usable.length < 2) {
    fail("two distinct signed-in providers with Plan mode and quota headroom are required", {
      candidates: probed,
    });
  } else {
    const [worker, reviewer] = usable;
    const project = await rpc("projects.add", { path: repoDir, name: "Chorus team smoke" });
    await rpc("projects.update", {
      projectId: project.id,
      patch: { defaultMode: "full" },
    });
    const run = await rpc("teams.create", {
      projectId: project.id,
      goal: `Create the file team-live-check.txt containing exactly "${MARKER}".
Before you finish, post a short status that mentions "live check" to the team board with report_status.
Then report your result in the chorus-result block.`,
      options: {
        conductor: refFor(worker),
        routing: {
          easy: [refFor(worker), refFor(reviewer)],
          medium: [refFor(worker), refFor(reviewer)],
          hard: [refFor(worker), refFor(reviewer)],
          hardest: [refFor(worker), refFor(reviewer)],
          reviewers: [refFor(reviewer), refFor(worker)],
          judges: [refFor(worker), refFor(reviewer)],
        },
        maxParallel: 2,
        reviewersPerTask: 1,
        maxReviewRounds: 1,
        passScore: 80,
        requirePlanApproval: false,
        requireFinalApproval: true,
        checkCommand: null,
        usageCutoffPercent: MAX_USED_PERCENT,
      },
    });

    const { run: finished, tasks, messages } = await waitForFinalApproval(run.id);
    const verdicts = tasks.flatMap((task) => task.verdicts);
    const verdict = verdicts[0];
    if (verdict === undefined) throw new Error("The run finished without a review verdict");
    if (verdict.independent !== true) {
      throw new Error("The verdict was not an independent cross-provider review");
    }
    const workerTask = tasks.find((task) => task.id === verdict.taskId);
    if (workerTask === undefined) throw new Error("The verdict named no worker task");
    if (verdict.reviewer.profileId === workerTask.assignee?.profileId) {
      throw new Error("The reviewer shares the worker's provider");
    }
    const thread = await readThread(verdict.threadId);
    assert.equal(thread.thread.mode, "plan", "The reviewer did not run in read-only Plan mode");
    assert.ok(workerTask.branch !== null, "The worker task recorded no branch");
    assert.ok(finished.integrationBranch !== null, "The run recorded no integration branch");

    const reviewerFileChanges = (thread.items ?? []).filter(
      ({ item }) => item?.type === "file_change",
    );
    assert.equal(
      reviewerFileChanges.length,
      0,
      `The reviewer emitted ${reviewerFileChanges.length} file change(s)`,
    );
    assert.equal(
      execFileSync("git", ["show", `${finished.integrationBranch}:team-live-check.txt`], {
        cwd: repoDir,
        encoding: "utf8",
        windowsHide: true,
      }).trim(),
      MARKER,
      "The integration branch does not contain the worker's file",
    );
    assert.ok(
      messages.some(
        (message) => message.from.role === "worker" && /live check/i.test(message.text),
      ),
      "The worker never posted its status through the team MCP bridge",
    );

    const merged = await rpc("teams.finish", { runId: finished.id, action: "merge" });
    assert.equal(
      execFileSync("git", ["show", "HEAD:team-live-check.txt"], {
        cwd: repoDir,
        encoding: "utf8",
        windowsHide: true,
      }).trim(),
      MARKER,
      "Merging the integration branch did not land the worker's file",
    );

    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          runId: finished.id,
          status: finished.status,
          mergedCommit: merged.commit,
          worker: workerTask.assignee,
          reviewers: verdicts.map((entry) => entry.reviewer),
          independent: verdict.independent,
          reviewerMode: thread.thread.mode,
          reviewerModifiedFiles: reviewerFileChanges.length,
          candidates: probed,
        },
        null,
        2,
      )}\n`,
    );
  }
} catch (error) {
  fail("the team live check did not finish", {
    error: error instanceof Error ? error.message : String(error),
  });
} finally {
  socket?.close();
  if (app !== null) await app.close().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  await rm(repoDir, { recursive: true, force: true, maxRetries: 5 });
}
