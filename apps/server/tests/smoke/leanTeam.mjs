import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { freemem, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { ServerFrameSchema, TeamEventSchema, TeamSnapshotSchema } from "@chorus/core";
import WebSocket from "ws";

import { createChorusApp } from "../../dist/index.js";

const execFileAsync = promisify(execFile);
const MAX_USED_PERCENT = 95;
const MIN_FREE_MB = 3072;
const DEADLINE_MS = 15 * 60 * 1000;
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const MEASURE_SCRIPT = join(REPO_ROOT, "scripts", "measure-process-tree.mjs");

const dataDir = await mkdtemp(join(tmpdir(), "chorus-lean-smoke-"));
const repoDirs = [];
let app = null;
let socket = null;
let nextId = 1;

async function makeRepo(label) {
  const repoDir = await mkdtemp(join(tmpdir(), `chorus-lean-smoke-repo-${label}-`));
  repoDirs.push(repoDir);
  const git = (...args) =>
    execFileAsync("git", args, { cwd: repoDir, encoding: "utf8", windowsHide: true });
  await git("init", "--quiet", "--initial-branch=main");
  await git("config", "user.name", "Chorus lean smoke");
  await git("config", "user.email", "chorus-lean-smoke@example.invalid");
  await writeFile(join(repoDir, "README.md"), "# Lean smoke workspace\n");
  await git("add", "README.md");
  await git("commit", "--quiet", "--message", "Initial workspace");
  return repoDir;
}

/** Prints the diagnostic and fails the script; never claims a pass it did not observe. */
function fail(reason, detail) {
  process.stdout.write(`${JSON.stringify({ ok: false, reason, ...detail }, null, 2)}\n`);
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

async function listProcesses() {
  const script =
    "@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine) | ConvertTo-Json -Compress";
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  const parsed = JSON.parse(stdout);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function descendantsOf(rows, rootPid) {
  const childrenByParent = new Map();
  for (const row of rows) {
    const siblings = childrenByParent.get(row.ParentProcessId) ?? [];
    siblings.push(row);
    childrenByParent.set(row.ParentProcessId, siblings);
  }
  const found = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const child of childrenByParent.get(current) ?? []) {
      found.push(child);
      queue.push(child.ProcessId);
    }
  }
  return found;
}

async function sampleRun(state) {
  try {
    const rows = await listProcesses();
    for (const row of descendantsOf(rows, process.pid)) {
      if (typeof row.Name !== "string" || row.Name.toLowerCase() !== "claude.exe") continue;
      const commandLine = typeof row.CommandLine === "string" ? row.CommandLine : "";
      if (commandLine.includes("--setting-sources project,local"))
        state.leanPids.add(row.ProcessId);
      else state.fullPids.add(row.ProcessId);
    }
  } catch {
    // A failed sample only loses that instant; the run outcome decides the result.
  }
  try {
    const { stdout } = await execFileAsync("node", [MEASURE_SCRIPT, String(process.pid)], {
      encoding: "utf8",
      windowsHide: true,
    });
    const measured = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
    if (typeof measured.privateMb === "number") {
      state.peakPrivateMb = Math.max(state.peakPrivateMb, measured.privateMb);
    }
  } catch {
    // The measured process may have no children between turns.
  }
}

/** Waits for a terminal team status while mirroring the run from its stream. */
async function waitForTerminal(runId) {
  const subId = nextId++;
  let run = null;
  socket.send(
    JSON.stringify({ t: "sub", id: subId, topic: { kind: "team", runId }, afterSeq: null }),
  );
  return new Promise((resolveRun, rejectRun) => {
    const timer = setTimeout(() => {
      socket.off("message", listener);
      rejectRun(new Error(`Team run did not finish within ${DEADLINE_MS}ms`));
    }, DEADLINE_MS);
    const settle = (settled) => {
      clearTimeout(timer);
      socket.off("message", listener);
      settled();
    };
    const listener = (raw) => {
      const frame = ServerFrameSchema.parse(JSON.parse(raw.toString()));
      if (frame.sub !== subId) return;
      if (frame.t === "snap") run = TeamSnapshotSchema.parse(frame.data).run;
      else if (frame.t === "ev") {
        const event = TeamEventSchema.parse(frame.event);
        if (event.type === "team.upserted") run = event.run;
      } else if (frame.t === "subend") {
        settle(() => rejectRun(new Error(`Team stream ended: ${frame.reason}`)));
        return;
      } else return;
      if (run === null) return;
      if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
        settle(() => resolveRun(run));
      }
    };
    socket.on("message", listener);
  });
}

async function runOnce({ project, ref }) {
  const state = { leanPids: new Set(), fullPids: new Set(), peakPrivateMb: 0 };
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      await sampleRun(state);
      await new Promise((resolveSleep) => setTimeout(resolveSleep, 2000));
    }
  })();
  try {
    const created = await rpc("teams.create", {
      projectId: project.id,
      goal: "Create hello.txt containing the single line: hello",
      options: {
        conductor: ref,
        routing: {
          easy: [ref],
          medium: [ref],
          hard: [ref],
          hardest: [ref],
          reviewers: [ref],
          judges: [ref],
        },
        maxParallel: 1,
        reviewersPerTask: 0,
        maxReviewRounds: 1,
        passScore: 80,
        requirePlanApproval: false,
        requireFinalApproval: false,
        checkCommand: null,
        usageCutoffPercent: MAX_USED_PERCENT,
      },
    });
    const finished = await waitForTerminal(created.id);
    return {
      status: finished.status,
      leanPids: state.leanPids.size,
      fullPids: state.fullPids.size,
      peakPrivateMb: state.peakPrivateMb,
      failure: finished.failure?.message ?? null,
    };
  } finally {
    sampling = false;
    await sampler.catch(() => undefined);
  }
}

async function stopLeftoverClaudeProcesses() {
  let rows;
  try {
    rows = await listProcesses();
  } catch {
    return [];
  }
  const leftovers = descendantsOf(rows, process.pid).filter(
    (row) => typeof row.Name === "string" && row.Name.toLowerCase() === "claude.exe",
  );
  for (const row of leftovers) {
    await execFileAsync("taskkill", ["/PID", String(row.ProcessId), "/T", "/F"], {
      windowsHide: true,
    }).catch(() => undefined);
  }
  return leftovers.map((row) => row.ProcessId);
}

try {
  const freeMb = Math.round(freemem() / (1024 * 1024));
  if (freeMb < MIN_FREE_MB) {
    fail("low_memory", { freeMb, requiredFreeMb: MIN_FREE_MB });
  } else {
    const sessionToken = randomBytes(32).toString("base64url");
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
      { handshakeTimeout: 5_000 },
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
      socket.send(
        JSON.stringify({ t: "sub", id: subId, topic: { kind: "shell" }, afterSeq: null }),
      );
    });
    const claudeProfile = shell.providers
      .map((entry) => entry.profile)
      .find((profile) => profile.enabled && profile.kind === "claude");

    let unavailableDetail = null;
    let ref = null;
    if (claudeProfile === undefined) {
      unavailableDetail = { reason: "no enabled claude profile" };
    } else {
      const entry = await rpc("providers.probe", { profileId: claudeProfile.id });
      const models = (entry.status?.models ?? []).map(({ id }) => id);
      const model = models.find((id) => /haiku/i.test(id)) ?? models[0];
      let usedPercent = 0;
      try {
        const quotaEntry = await rpc("providers.refreshQuota", {
          profileId: claudeProfile.id,
        });
        usedPercent = Math.max(
          0,
          ...(quotaEntry.quota?.windows ?? []).map(({ usedPercent: used }) => used),
        );
      } catch {
        usedPercent = 0;
      }
      if (
        entry.status?.signedIn !== "yes" ||
        model === undefined ||
        usedPercent >= MAX_USED_PERCENT
      ) {
        unavailableDetail = {
          reason: "claude is not signed in, has no model, or is at its quota limit",
          profileId: claudeProfile.id,
          signedIn: entry.status?.signedIn ?? null,
          models,
          usedPercent,
        };
      } else {
        ref = { profileId: claudeProfile.id, model };
      }
    }

    if (ref === null) {
      fail("claude_unavailable", unavailableDetail ?? {});
    } else {
      const repoA = await makeRepo("a");
      const projectA = await rpc("projects.add", { path: repoA, name: "Chorus lean smoke A" });
      await rpc("projects.update", {
        projectId: projectA.id,
        patch: { defaultMode: "full" },
      });
      const runA = await runOnce({ project: projectA, ref });

      await rpc("preferences.update", { patch: { leanTeamAgents: false } });
      const repoB = await makeRepo("b");
      const projectB = await rpc("projects.add", { path: repoB, name: "Chorus lean smoke B" });
      await rpc("projects.update", {
        projectId: projectB.id,
        patch: { defaultMode: "full" },
      });
      const runB = await runOnce({ project: projectB, ref });

      socket?.close();
      socket = null;
      await app.close().catch(() => undefined);
      app = null;
      const stopped = await stopLeftoverClaudeProcesses();

      const ok =
        runA.status === "completed" &&
        runB.status === "completed" &&
        runA.leanPids >= 1 &&
        runA.fullPids >= 1 &&
        runB.leanPids === 0;
      process.stdout.write(
        `${JSON.stringify(
          {
            ok,
            profileId: ref.profileId,
            model: ref.model,
            freeMb,
            stoppedLeftoverPids: stopped,
            runs: { leanOn: runA, leanOff: runB },
          },
          null,
          2,
        )}\n`,
      );
      if (!ok) process.exitCode = 1;
    }
  }
} catch (error) {
  fail("the lean team smoke did not finish", {
    error: error instanceof Error ? error.message : String(error),
  });
} finally {
  socket?.close();
  if (app !== null) await app.close().catch(() => undefined);
  await stopLeftoverClaudeProcesses().catch(() => undefined);
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  for (const repoDir of repoDirs) {
    await rm(repoDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
}
