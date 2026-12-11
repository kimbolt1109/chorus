#!/usr/bin/env node
/**
 * Measures what one `usage.summary` call costs the server process.
 *
 * Boots the built server in-process (apps/server/dist) on an empty temporary data directory, as
 * scripts/check-usage-totals.mjs does, asks it to rescan the tools' own records, then calls
 * `usage.summary` for 7d, all and 7d again. The third call repeats the first, so it shows what a
 * repeat request costs. Prints numbers only; the home folder is only read and the temporary
 * directory is removed.
 *
 *   pnpm run build
 *   node --expose-gc scripts/measure-usage-summary.mjs [--models]
 *
 * `--expose-gc` lets the script collect between calls, so each call's own growth is visible.
 * `--models` also lists each model id found in the records with its row count (ids only).
 */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const entry = join(repo, "apps", "server", "dist", "index.js");
if (!existsSync(entry)) {
  console.error("apps/server/dist/index.js is missing; run `pnpm run build` first");
  process.exit(1);
}

const mb = (bytes) => Math.round(bytes / 1048576);
const peakMb = () => Math.round(process.resourceUsage().maxRSS / 1024);

function snapshot(label) {
  const usage = process.memoryUsage();
  console.log(
    `${label}: rss ${mb(usage.rss)} MB, heapUsed ${mb(usage.heapUsed)} MB, process peak ${peakMb()} MB`,
  );
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => resolve(socket), { once: true });
    socket.addEventListener("error", () => reject(new Error("could not reach the app")), {
      once: true,
    });
  });
}

let nextId = 0;
function call(socket, method, params) {
  const id = (nextId += 1);
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      let frame;
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (frame.id !== id || (frame.t !== "res" && frame.t !== "err")) return;
      socket.removeEventListener("message", onMessage);
      if (frame.t === "res") resolve(frame.result);
      else reject(new Error(`${method} failed: ${frame.error?.code ?? "unknown"}`));
    };
    socket.addEventListener("message", onMessage);
    socket.send(JSON.stringify({ t: "req", id, method, params }));
  });
}

const { createChorusApp } = await import(pathToFileURL(entry).href);
const root = await mkdtemp(join(tmpdir(), "uriel-summary-cost-"));
const dataDir = join(root, "data");
const token = randomBytes(32).toString("base64url");
const originalStderr = process.stderr.write;
// The server's own log lines are not part of this report.
process.stderr.write = () => true;
let app = null;
try {
  app = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir,
      logLevel: "warn",
      sessionToken: token,
      webDir: null,
      publicUrl: "http://127.0.0.1:0",
      env: { ...process.env },
    },
    homeDir: homedir(),
    startBackgroundWork: false,
    // Finds no tool, so building the app starts no other program.
    commandRunner: {
      run: async () => ({ found: false, exitCode: null, stdout: "", stderr: "" }),
      launchInteractiveAuth: async () => ({ command: "", launched: false, message: "disabled" }),
    },
    tokenVault: {
      protect: async () => {
        throw new Error("the token vault is not available in this measurement");
      },
      unprotect: async () => {
        throw new Error("the token vault is not available in this measurement");
      },
    },
  });
  await new Promise((done) => app.server.listen(0, "127.0.0.1", done));
  const { port } = app.server.address();
  const socket = await connect(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);

  snapshot("booted, before any scan");
  const scanStarted = Date.now();
  await call(socket, "usage.rescan", {});
  console.log(`full first scan took ${Math.round((Date.now() - scanStarted) / 1000)} s`);
  globalThis.gc?.();
  snapshot("after the first scan, collected");

  for (const range of ["7d", "all", "7d"]) {
    const before = process.memoryUsage();
    const started = Date.now();
    const summary = await call(socket, "usage.summary", { range });
    const after = process.memoryUsage();
    console.log(
      `usage.summary ${range}: ${Date.now() - started} ms, heapUsed ${mb(before.heapUsed)} -> ${mb(after.heapUsed)} MB, rss ${mb(before.rss)} -> ${mb(after.rss)} MB, total tokens ${summary.totals?.totalTokens ?? "n/a"}`,
    );
    globalThis.gc?.();
  }
  socket.close();
} finally {
  if (app !== null) await app.close();
  process.stderr.write = originalStderr;
}

// Row counts from the temporary database this run made, never the installed app's data.
try {
  const files = existsSync(dataDir)
    ? readdirSync(dataDir).filter((name) => /\.(db|sqlite|sqlite3)$/i.test(name))
    : [];
  for (const name of files) {
    const db = new DatabaseSync(join(dataDir, name), { readOnly: true });
    try {
      const total = db.prepare("SELECT COUNT(*) AS n FROM external_usage").get();
      const bySource = db
        .prepare("SELECT source, COUNT(*) AS n FROM external_usage GROUP BY source")
        .all();
      console.log(
        `external_usage rows ${total.n} (${bySource.map((row) => `${row.source} ${row.n}`).join(", ")})`,
      );
      if (process.argv.includes("--models")) {
        // Model ids and row counts only, so a price table can be checked against what occurs.
        const models = db
          .prepare(
            "SELECT source, model, COUNT(*) AS n FROM external_usage GROUP BY source, model ORDER BY source, n DESC",
          )
          .all();
        for (const row of models) console.log(`  ${row.source}  ${row.model}  ${row.n}`);
      }
    } finally {
      db.close();
    }
  }
  if (files.length === 0) console.log("no database file found in the temporary data folder");
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
