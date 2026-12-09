#!/usr/bin/env node
/**
 * Proves the Usage page's totals (spec section 11.6, ADR 019) by a second route.
 *
 * Route one reads each tool's own files whole, with no remembered positions:
 *   - Claude Code: every .jsonl under <home>/.claude/projects, one count per message id plus
 *     request id, keeping the last row seen.
 *   - Codex: each rollout file under <home>/.codex/sessions and archived_sessions, taking the
 *     file's FINAL total_token_usage (the app adds up growth step by step instead).
 *   - OpenCode: <home>/.local/share/opencode/opencode.db, opened read-only, summed per message.
 *   - Antigravity keeps no token records on this PC, so it is skipped.
 * Route two boots the built server in-process (apps/server/dist) on an empty temporary data
 * directory, asks it to rescan, and reads the all-time summary per tool.
 *
 * Only numbers are printed: no message text, prompt, path, id or key ever leaves this script. The
 * home folder is only read. <home>/.claude/stats-cache.json is shown as reported, not enforced.
 *
 * The recompute runs before the app scan and, when a record file changed in between (a tool was
 * still writing), again after it. The app's total must then fall between the two, because the
 * files only grow. With nothing changing, the two must be equal.
 *
 * Usage: node scripts/check-usage-totals.mjs [--home <dir>] [--json]
 * Exit:  0 every pair matches, 1 a pair differs, 2 the check could not run.
 */

import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdtemp, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = resolve(SCRIPT_DIR, "..", "apps", "server", "dist", "index.js");

const KINDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"];
const KIND_LABELS = {
  inputTokens: "input",
  outputTokens: "output",
  cacheReadTokens: "cache read",
  cacheWriteTokens: "cache write",
};
const TOOLS = ["claude_code", "codex", "opencode"];
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const BUSY_RETRIES = 3;
const BUSY_RETRY_DELAY_MS = 200;
const RPC_TIMEOUT_MS = 15 * 60 * 1000;

/** Raised for a problem with how the script was run or what it needs, not for a mismatch. */
class CheckError extends Error {}

main().then(
  ({ output, code }) => finish(output, code),
  (error) => {
    process.stderr.write(
      `error: ${error instanceof CheckError ? error.message : describe(error)}\n`,
    );
    finish("", 2);
  },
);

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return { output: `${usageText()}\n`, code: 0 };
  const home = options.home;

  const before = await fingerprint(home);
  const recomputedBefore = await recomputeAll(home);
  const app = await readAppTotals(home);
  const changed = (await fingerprint(home)) !== before;
  const recomputedAfter = changed ? await recomputeAll(home) : recomputedBefore;

  const report = buildReport({ recomputedBefore, recomputedAfter, app, changed });
  report.reported = await readStatsCache(home);
  const differing = report.pairs.filter((pair) => !pair.match).length;
  const output = options.json ? `${JSON.stringify(report, null, 2)}\n` : renderTable(report);
  return { output, code: differing === 0 ? 0 : 1 };
}

function parseArgs(args) {
  const options = { home: homedir(), json: false, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--home") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new CheckError(`--home needs a folder\n${usageText()}`);
      }
      options.home = resolve(value);
      index += 1;
    } else {
      throw new CheckError(`unknown option ${arg}\n${usageText()}`);
    }
  }
  return options;
}

function usageText() {
  return [
    "usage: node scripts/check-usage-totals.mjs [--home <dir>] [--json]",
    "  --home <dir>  the home folder to read (default: this user's home folder)",
    "  --json        print the result as JSON instead of a table",
    "exit: 0 every pair matches, 1 a pair differs, 2 the check could not run",
  ].join("\n");
}

function finish(text, code) {
  if (text === "") process.exit(code);
  process.stdout.write(text, () => process.exit(code));
}

// ---------------------------------------------------------------------------------------------
// Route one: recompute from each tool's own files.

async function recomputeAll(home) {
  return {
    claude_code: await recomputeClaude(home),
    codex: await recomputeCodex(home),
    opencode: await recomputeOpencode(home),
  };
}

async function recomputeClaude(home) {
  const files = await listFiles(join(home, ".claude", "projects"), (name) =>
    name.endsWith(".jsonl"),
  );
  const counted = new Map();
  const notes = { files: files.length, rowsSeen: 0, rowsUnattributable: 0, unparseableLines: 0 };
  let withoutFinalNewline = 0;

  for (const file of files) {
    if (await lacksFinalNewline(file)) withoutFinalNewline += 1;
    for await (const text of linesOf(file)) {
      let record;
      try {
        record = JSON.parse(text);
      } catch {
        notes.unparseableLines += 1;
        continue;
      }
      if (!isObject(record) || record.type !== "assistant") continue;
      const message = record.message;
      const usage = isObject(message) ? message.usage : null;
      if (!isObject(message) || !isObject(usage) || message.model === "<synthetic>") continue;

      notes.rowsSeen += 1;
      if (
        typeof message.id !== "string" ||
        typeof record.sessionId !== "string" ||
        typeof record.timestamp !== "string" ||
        Number.isNaN(Date.parse(record.timestamp))
      ) {
        notes.rowsUnattributable += 1;
        continue;
      }
      const requestId = typeof record.requestId === "string" ? record.requestId : "";
      counted.set(`${message.id}:${requestId}`, [
        countOf(usage.input_tokens),
        countOf(usage.output_tokens),
        countOf(usage.cache_read_input_tokens),
        countOf(usage.cache_creation_input_tokens),
      ]);
    }
  }

  const totals = zeroTotals();
  for (const [input, output, cacheRead, cacheWrite] of counted.values()) {
    totals.inputTokens += input;
    totals.outputTokens += output;
    totals.cacheReadTokens += cacheRead;
    totals.cacheWriteTokens += cacheWrite;
  }
  return {
    totals,
    notes: {
      ...notes,
      messagesCounted: counted.size,
      repeatedRowsDropped: notes.rowsSeen - notes.rowsUnattributable - counted.size,
      filesWithoutFinalNewline: withoutFinalNewline,
    },
  };
}

async function recomputeCodex(home) {
  const accept = (name) => name.startsWith("rollout-") && name.endsWith(".jsonl");
  const folders = await Promise.all(
    ["sessions", "archived_sessions"].map((folder) =>
      listFiles(join(home, ".codex", folder), accept),
    ),
  );
  const files = [...new Set(folders.flat())].sort();
  const totals = zeroTotals();
  const notes = { files: files.length, sessionsCounted: 0, sessionsWithCounterReset: 0 };
  let withoutFinalNewline = 0;

  for (const file of files) {
    if (await lacksFinalNewline(file)) withoutFinalNewline += 1;
    let last = null;
    let reset = false;
    for await (const text of linesOf(file)) {
      let record;
      try {
        record = JSON.parse(text);
      } catch {
        continue;
      }
      const payload = isObject(record) ? record.payload : null;
      if (!isObject(payload) || record.type !== "event_msg" || payload.type !== "token_count") {
        continue;
      }
      const total = isObject(payload.info) ? payload.info.total_token_usage : null;
      if (!isObject(total) || typeof record.timestamp !== "string") continue;
      if (Number.isNaN(Date.parse(record.timestamp))) continue;
      const current = {
        input: countOf(total.input_tokens),
        cached: countOf(total.cached_input_tokens),
        output: countOf(total.output_tokens),
        cacheWrite: countOf(total.cache_write_input_tokens),
      };
      if (last !== null && isLower(current, last)) reset = true;
      last = current;
    }
    if (last === null) continue;
    notes.sessionsCounted += 1;
    if (reset) notes.sessionsWithCounterReset += 1;
    totals.inputTokens += Math.max(0, last.input - last.cached);
    totals.outputTokens += last.output;
    totals.cacheReadTokens += last.cached;
    totals.cacheWriteTokens += last.cacheWrite;
  }
  return { totals, notes: { ...notes, filesWithoutFinalNewline: withoutFinalNewline } };
}

function isLower(current, last) {
  return (
    current.input < last.input ||
    current.cached < last.cached ||
    current.output < last.output ||
    current.cacheWrite < last.cacheWrite
  );
}

async function recomputeOpencode(home) {
  const path = join(home, ".local", "share", "opencode", "opencode.db");
  if (!(await isFile(path))) {
    return {
      totals: zeroTotals(),
      notes: { databases: 0, messagesCounted: 0, messagesSkipped: 0 },
    };
  }
  const { DatabaseSync } = await import("node:sqlite");

  for (let attempt = 0; ; attempt += 1) {
    const totals = zeroTotals();
    let counted = 0;
    let skipped = 0;
    try {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const statement = db.prepare(
          "SELECT id, session_id, time_created, time_updated, data FROM message",
        );
        for (const row of statement.iterate()) {
          const parsed = opencodeTokens(row);
          if (parsed === "ignored") continue;
          if (parsed === "unreadable") {
            skipped += 1;
            continue;
          }
          counted += 1;
          for (const kind of KINDS) totals[kind] += parsed[kind];
        }
      } finally {
        db.close();
      }
      return {
        totals,
        notes: { databases: 1, messagesCounted: counted, messagesSkipped: skipped },
      };
    } catch (error) {
      if (attempt >= BUSY_RETRIES || !isBusy(error)) throw error;
      await delay(BUSY_RETRY_DELAY_MS);
    }
  }
}

/** The four counts of one OpenCode message row, or why the row does not count. */
function opencodeTokens(row) {
  const { id, session_id: sessionId, time_created: created, time_updated: updated, data } = row;
  if (typeof id !== "string" || typeof sessionId !== "string" || typeof data !== "string") {
    return "unreadable";
  }
  if (typeof created !== "number" || typeof updated !== "number") return "unreadable";
  let record;
  try {
    record = JSON.parse(data);
  } catch {
    return "unreadable";
  }
  if (!isObject(record) || record.role !== "assistant" || !isObject(record.tokens)) {
    return "ignored";
  }
  if (Number.isNaN(new Date(created).getTime())) return "unreadable";
  const tokens = record.tokens;
  const cache = isObject(tokens.cache) ? tokens.cache : {};
  return {
    inputTokens: countOf(tokens.input),
    outputTokens: countOf(tokens.output) + countOf(tokens.reasoning),
    cacheReadTokens: countOf(cache.read),
    cacheWriteTokens: countOf(cache.write),
  };
}

/** What Claude Code itself reports in stats-cache.json, or null when the file is absent. */
async function readStatsCache(home) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(join(home, ".claude", "stats-cache.json"), "utf8"));
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  const totals = zeroTotals();
  const usageByModel = isObject(parsed.modelUsage) ? Object.values(parsed.modelUsage) : [];
  for (const entry of usageByModel) {
    if (!isObject(entry)) continue;
    totals.inputTokens += countOf(entry.inputTokens);
    totals.outputTokens += countOf(entry.outputTokens);
    totals.cacheReadTokens += countOf(entry.cacheReadInputTokens);
    totals.cacheWriteTokens += countOf(entry.cacheCreationInputTokens);
  }
  let dailyTokens = 0;
  const days = Array.isArray(parsed.dailyModelTokens) ? parsed.dailyModelTokens : [];
  for (const day of days) {
    if (!isObject(day) || !isObject(day.tokensByModel)) continue;
    for (const value of Object.values(day.tokensByModel)) dailyTokens += countOf(value);
  }
  return { claude_code: totals, dailyTokens };
}

// ---------------------------------------------------------------------------------------------
// Route two: the app's own totals, from the built server.

async function readAppTotals(home) {
  if (!existsSync(SERVER_ENTRY)) {
    throw new CheckError("apps/server/dist/index.js is missing; run `pnpm run build` first");
  }
  const { createChorusApp } = await import(pathToFileURL(SERVER_ENTRY).href);
  const root = await mkdtemp(join(tmpdir(), "uriel-usage-check-"));
  const token = randomBytes(32).toString("base64url");
  const logs = countLogLines();
  let app = null;
  let socket = null;

  try {
    app = createChorusApp({
      config: {
        port: 0,
        host: "127.0.0.1",
        dataDir: join(root, "data"),
        logLevel: "warn",
        sessionToken: token,
        webDir: null,
        publicUrl: "http://127.0.0.1:0",
        env: { ...process.env },
      },
      homeDir: home,
      startBackgroundWork: false,
      commandRunner: idleCommandRunner(),
      tokenVault: idleTokenVault(),
    });
    await new Promise((done) => app.server.listen(0, "127.0.0.1", done));
    const { port } = app.server.address();
    socket = await connect(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);

    await call(socket, "usage.rescan", {});
    const summary = await call(socket, "usage.summary", { range: "all" });

    const bySource = new Map(summary.bySource.map((entry) => [entry.source, entry.amounts]));
    const tools = {};
    for (const tool of TOOLS) {
      const amounts = bySource.get(tool);
      tools[tool] = { totals: zeroTotals(), notes: {} };
      for (const kind of KINDS) tools[tool].totals[kind] = amounts?.[kind] ?? 0;
    }
    return { tools, appWarnings: logs.count() };
  } finally {
    socket?.close();
    try {
      await app?.close();
    } finally {
      logs.stop();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
}

/** Counts the app's warning and error log lines and drops them: log fields can hold paths. */
function countLogLines() {
  const original = process.stderr.write;
  let seen = 0;
  process.stderr.write = (chunk, encodingOrCallback, callback) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    if (/"level":"(warn|error)"/.test(text)) seen += 1;
    const done = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
    if (typeof done === "function") done();
    return true;
  };
  return {
    count: () => seen,
    stop: () => {
      process.stderr.write = original;
    },
  };
}

/** A command runner that finds no tool, so building the app starts no other program. */
function idleCommandRunner() {
  return {
    run: async () => ({ found: false, exitCode: null, stdout: "", stderr: "" }),
    launchInteractiveAuth: async () => ({ command: "", launched: false, message: "disabled" }),
  };
}

function idleTokenVault() {
  const refuse = async () => {
    throw new Error("the token vault is not available in this check");
  };
  return { protect: refuse, unprotect: refuse };
}

function connect(url) {
  return new Promise((resolveSocket, reject) => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => resolveSocket(socket), { once: true });
    socket.addEventListener("error", () => reject(new CheckError("could not reach the app")), {
      once: true,
    });
    socket.addEventListener("close", (event) => {
      if (event.code === 4401) reject(new CheckError("the app refused the session token"));
    });
  });
}

let nextRequestId = 0;

function call(socket, method, params) {
  const id = (nextRequestId += 1);
  return new Promise((resolveCall, reject) => {
    const timer = setTimeout(
      () => reject(new CheckError(`the app did not answer ${method} in time`)),
      RPC_TIMEOUT_MS,
    );
    const onMessage = (event) => {
      let frame;
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (frame.id !== id || (frame.t !== "res" && frame.t !== "err")) return;
      clearTimeout(timer);
      socket.removeEventListener("message", onMessage);
      if (frame.t === "res") resolveCall(frame.result);
      else reject(new CheckError(`${method} failed: ${frame.error?.code ?? "unknown"}`));
    };
    socket.addEventListener("message", onMessage);
    socket.send(JSON.stringify({ t: "req", id, method, params }));
  });
}

// ---------------------------------------------------------------------------------------------
// Comparing and printing.

function buildReport({ recomputedBefore, recomputedAfter, app, changed }) {
  const pairs = [];
  for (const tool of TOOLS) {
    for (const kind of KINDS) {
      const low = Math.min(recomputedBefore[tool].totals[kind], recomputedAfter[tool].totals[kind]);
      const high = Math.max(
        recomputedBefore[tool].totals[kind],
        recomputedAfter[tool].totals[kind],
      );
      const appValue = app.tools[tool].totals[kind];
      const offBy = appValue < low ? appValue - low : appValue > high ? appValue - high : 0;
      pairs.push({
        tool,
        kind,
        recomputedLow: low,
        recomputedHigh: high,
        app: appValue,
        offBy,
        match: offBy === 0,
      });
    }
  }
  return {
    ok: pairs.every((pair) => pair.match),
    homeChangedDuringCheck: changed,
    pairs,
    skipped: ["antigravity"],
    notes: {
      claude_code: recomputedAfter.claude_code.notes,
      codex: recomputedAfter.codex.notes,
      opencode: recomputedAfter.opencode.notes,
      appWarnings: app.appWarnings,
    },
    reported: null,
  };
}

function renderTable(report) {
  const showReported = report.reported !== null;
  const rows = report.pairs.map((pair) => {
    const reported =
      pair.tool === "claude_code" ? report.reported?.claude_code?.[pair.kind] : undefined;
    const cells = [
      pair.tool,
      KIND_LABELS[pair.kind],
      pair.recomputedLow === pair.recomputedHigh
        ? String(pair.recomputedLow)
        : `${pair.recomputedLow}-${pair.recomputedHigh}`,
      String(pair.app),
      String(pair.offBy),
    ];
    return showReported ? [...cells, reported === undefined ? "" : String(reported)] : cells;
  });
  const header = ["tool", "tokens", "recomputed", "app", "off by"];
  if (showReported) header.push("reported (not enforced)");
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => (row[column] ?? "").length)),
  );
  const line = (cells) =>
    cells
      .map((cell, column) =>
        column < 2 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]),
      )
      .join("  ")
      .trimEnd();

  const lines = [line(header), line(widths.map((width) => "-".repeat(width))), ...rows.map(line)];
  if (report.reported !== null) {
    lines.push(
      "",
      `stats-cache.json daily total (reported, not enforced): ${report.reported.dailyTokens}`,
    );
  }
  const { claude_code: claude, codex, opencode, appWarnings } = report.notes;
  lines.push(
    "",
    `claude_code: ${claude.files} files, ${claude.messagesCounted} messages counted, ${claude.repeatedRowsDropped} repeated rows dropped, ${claude.rowsUnattributable} rows without id/session/time, ${claude.unparseableLines} unparseable lines`,
    `codex: ${codex.files} files, ${codex.sessionsCounted} sessions counted, ${codex.sessionsWithCounterReset} with a counter reset`,
    `opencode: ${opencode.databases} database, ${opencode.messagesCounted} messages counted, ${opencode.messagesSkipped} unreadable`,
    `antigravity: no local token records, skipped`,
    `app log warnings during the scan: ${appWarnings}`,
  );
  if (report.homeChangedDuringCheck) {
    lines.push(
      "a tool wrote to its records during the check, so the app's total only has to fall between the two recomputes",
    );
  }
  const differing = report.pairs.filter((pair) => !pair.match).length;
  lines.push(
    differing === 0 ? "result: every pair matches" : `result: ${differing} pair(s) differ`,
  );
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// Small helpers.

function zeroTotals() {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countOf(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

async function* linesOf(path) {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const text of lines) {
    if (text !== "") yield text;
  }
}

async function lacksFinalNewline(path) {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    await handle.close();
  }
}

/** Every file under `root` whose name `accept` allows; none when `root` does not exist. */
async function listFiles(root, accept) {
  const found = [];
  async function walk(folder) {
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
      throw error;
    }
    for (const entry of entries) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && accept(entry.name)) found.push(full);
    }
  }
  await walk(root);
  return found.sort();
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** A hash of the size and modified time of every record file, to see whether any was written. */
async function fingerprint(home) {
  const claude = await listFiles(join(home, ".claude", "projects"), (name) =>
    name.endsWith(".jsonl"),
  );
  const rollout = (name) => name.startsWith("rollout-") && name.endsWith(".jsonl");
  const codex = [
    ...(await listFiles(join(home, ".codex", "sessions"), rollout)),
    ...(await listFiles(join(home, ".codex", "archived_sessions"), rollout)),
  ];
  const database = join(home, ".local", "share", "opencode", "opencode.db");
  const hash = createHash("sha1");
  for (const file of [...claude, ...codex, database, `${database}-wal`]) {
    try {
      const { size, mtimeMs } = await stat(file);
      hash.update(`${file}\0${size}\0${mtimeMs}\n`);
    } catch {
      hash.update(`${file}\0absent\n`);
    }
  }
  return hash.digest("hex");
}

function isBusy(error) {
  const code = isObject(error) && typeof error.errcode === "number" ? error.errcode : null;
  return code !== null && ((code & 0xff) === SQLITE_BUSY || (code & 0xff) === SQLITE_LOCKED);
}

function delay(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

/** An error named without its message: messages from the file system carry paths. */
function describe(error) {
  if (isObject(error) || error instanceof Error) {
    const code = error.code ?? error.errstr ?? error.name;
    return typeof code === "string" ? code : "unexpected error";
  }
  return "unexpected error";
}
