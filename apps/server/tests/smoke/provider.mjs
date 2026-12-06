import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { on, once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import { ServerFrameSchema } from "@chorus/core";
import WebSocket from "ws";

import { createChorusApp } from "../../dist/index.js";

const [profileId, modelId, option, ...extra] = process.argv.slice(2);
const withoutQuotaReport = profileId === "opencode" && option === "--without-quota-report";
if (!profileId || extra.length > 0 || (option !== undefined && !withoutQuotaReport)) {
  throw new Error(
    "Usage: pnpm run smoke:provider <profile> [model] [--without-quota-report for OpenCode]",
  );
}

const dataDir = await mkdtemp(join(tmpdir(), "chorus-provider-smoke-"));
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
const app = createChorusApp({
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
let socket;
let nextId = 1;

async function rpc(method, params) {
  const id = nextId++;
  const frames = on(socket, "message", { signal: globalThis.AbortSignal.timeout(90_000) });
  socket.send(JSON.stringify({ t: "req", id, method, params }));
  for await (const [raw] of frames) {
    const frame = ServerFrameSchema.parse(JSON.parse(raw.toString()));
    if (frame.id !== id) continue;
    if (frame.t === "err") throw new Error(`${method} failed (${frame.error.code})`);
    if (frame.t === "res") return frame.result;
  }
  throw new Error(`${method} returned no response`);
}

async function smokeTurn(entry, quota) {
  assert.notEqual(entry.status?.signedIn, "no", "Sign in through the CLI before running a turn");
  const model = entry.status?.models.find(({ id }) => id === modelId);
  assert.ok(model, `Model ${modelId} was absent from the discovered catalog`);
  const windows = (quota?.windows ?? []).filter(
    ({ pool }) => pool === null || pool === model.quotaPool,
  );
  assert.ok(
    windows.length > 0 || (withoutQuotaReport && !entry.capabilities.reportsQuota),
    "The CLI did not report quota for this model",
  );
  assert.ok(
    windows.every(({ usedPercent }) => usedPercent < 100),
    "The CLI reports an exhausted quota window for this model",
  );
  const modes = entry.capabilities.permissionModes;
  const mode = modes.includes("plan") ? "plan" : withoutQuotaReport ? "auto" : "ask";
  assert.ok(modes.includes(mode), "The provider does not support the smoke test's permission mode");
  if (withoutQuotaReport) {
    await writeFile(
      join(dataDir, "opencode.json"),
      JSON.stringify({
        model: modelId,
        permissions: [{ action: "*", resource: "*", effect: "deny" }],
      }),
    );
  }

  const project = await rpc("projects.add", { path: dataDir, name: "Chorus provider smoke" });
  const thread = await rpc("threads.create", {
    projectId: project.id,
    profileId,
    worktree: null,
    mode,
    model: { model: modelId, ...(model.efforts.includes("low") ? { effort: "low" } : {}) },
  });
  const { runId } = await rpc("threads.send", {
    threadId: thread.id,
    text: "Reply with exactly CHORUS_SMOKE_OK. Perform no actions and use no tools.",
    attachments: [],
    delivery: "queue",
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const { runs, items } = await rpc("threads.history", {
      threadId: thread.id,
      beforeOrdinal: 2,
      maxRuns: 1,
    });
    const run = runs.find(({ id }) => id === runId);
    if (run?.status === "failed" || run?.status === "interrupted") {
      const reason = run.failure ? ` (${run.failure.class}): ${run.failure.message}` : "";
      throw new Error(`Turn ${run.status}${reason}`);
    }
    if (run?.status === "completed") {
      const reply = items
        .flatMap(({ item }) => (item.type === "assistant_message" ? [item.text] : []))
        .join("\n");
      assert.ok(
        reply.includes("CHORUS_SMOKE_OK"),
        "The assistant response did not contain the smoke marker",
      );
      process.stdout.write(`${profileId} ${modelId} completed the smoke turn.\n`);
      return;
    }
    await delay(250);
  }
  throw new Error("The smoke turn did not settle within 60 seconds");
}

try {
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const address = app.server.address();
  assert.ok(address && typeof address !== "string");
  socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws`, {
    headers: { authorization: `Bearer ${sessionToken}` },
    handshakeTimeout: 5_000,
  });
  await once(socket, "open");
  const entry = await rpc("providers.probe", { profileId });
  const { quota } = await rpc("providers.refreshQuota", { profileId });
  process.stdout.write(
    `${JSON.stringify(
      {
        profile: profileId,
        installed: entry.status?.installed,
        signedIn: entry.status?.signedIn,
        version: entry.status?.version,
        models: entry.status?.models.map(({ id }) => id),
        quota: quota?.windows ?? [],
      },
      null,
      2,
    )}\n`,
  );
  if (modelId !== undefined) await smokeTurn(entry, quota);
} finally {
  socket?.close();
  await app.close();
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
}
