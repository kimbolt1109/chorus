#!/usr/bin/env node
/**
 * Proves the Usage page's totals (spec section 11.6, ADR 019) by a second route.
 *
 * Route one reads each tool's own files whole, with no remembered positions:
 *   - Claude Code: every .jsonl under <home>/.claude/projects, one count per message id plus
 *     request id, keeping the last row seen.
 *   - Codex: each rollout file under <home>/.codex/sessions and archived_sessions, taking the
 *     file's FINAL total_token_usage (the app adds up growth step by step instead). A forked
 *     session's total goes on from its parent's, so the parent's part is taken off (ADR 031).
 *   - OpenCode: <home>/.local/share/opencode/opencode.db, opened read-only, summed per message:
 *     the assistant rows of session_message (OpenCode 2.x) plus the assistant rows of the early
 *     message table whose id is not among them, because OpenCode copied the early messages into
 *     session_message under the same ids.
 *   - Antigravity keeps no token records on this PC, so it is skipped.
 * Route two boots the built server in-process (apps/server/dist) on an empty temporary data
 * directory, asks it to rescan, and reads the all-time summary per tool.
 *
 * Only numbers are printed: no message text, prompt, path, id or key ever leaves this script. The
 * home folder is only read.
 *
 * Claude Code deletes transcripts after about a month, and the app adds the older history from
 * <home>/.claude/stats-cache.json (its own running totals). So Claude Code is proved twice:
 *   - per message ("pairs"): the transcripts recomputed above against the per-message amounts the
 *     app holds, read from the app's per-day figures, which never include the older history;
 *   - all time ("allTimePairs"): the app's all-time total against a second route that needs no
 *     app code: per model and kind, the larger of the cache's lifetime count and the transcript
 *     rows from before the day the cache names (<lastComputedDate>), plus the rows from that day
 *     on. Claude Code reads its transcripts again from that day on, and so does the app. With no
 *     usable cache (missing, or a layout other than version 5) there is nothing to add.
 *
 * Codex also deletes old rollout files but keeps each thread's total in <home>/.codex/state_N.sqlite
 * (the highest N), which has no split into kinds. What the app adds from it ("allTimePairs", kind
 * total only: its total minus its four kinds) is proved per thread as how far `tokens_used`
 * exceeds the rollout's final total, so a thread with no file adds all of its total, a thread the
 * file covers adds nothing, and a file with no thread adds nothing. With the four kinds proved
 * above, that makes the larger of the thread's total and the rollout's the all-time count.
 *
 * The cache's own totals are also shown beside the all-time rows, as reported.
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
import { basename, dirname, join, resolve } from "node:path";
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
  totalOnlyTokens: "total only",
};
const TOOLS = ["claude_code", "codex", "opencode"];
/** The key of Claude Code's all-time recompute, which adds the older history of stats-cache.json. */
const ALL_TIME = "claude_code_all_time";
/** The layout of stats-cache.json the app reads; any other version adds nothing. */
const STATS_CACHE_VERSION = 5;
/** The key of Codex's all-time recompute, which adds the threads whose rollout files are gone. */
const CODEX_ALL_TIME = "codex_all_time";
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
  const differing = [...report.pairs, ...report.allTimePairs].filter((pair) => !pair.match).length;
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
  const claude = await recomputeClaude(home);
  const codex = await recomputeCodex(home);
  return {
    claude_code: claude,
    [ALL_TIME]: await recomputeClaudeAllTime(home, claude),
    codex,
    [CODEX_ALL_TIME]: await recomputeCodexAllTime(home, codex),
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
      counted.set(`${message.id}:${requestId}`, {
        model:
          typeof message.model === "string" && message.model !== "" ? message.model : "unknown",
        day: localDay(new Date(record.timestamp)),
        kinds: [
          countOf(usage.input_tokens),
          countOf(usage.output_tokens),
          countOf(usage.cache_read_input_tokens),
          countOf(usage.cache_creation_input_tokens),
        ],
      });
    }
  }

  const totals = zeroTotals();
  for (const { kinds } of counted.values()) {
    const [input, output, cacheRead, cacheWrite] = kinds;
    totals.inputTokens += input;
    totals.outputTokens += output;
    totals.cacheReadTokens += cacheRead;
    totals.cacheWriteTokens += cacheWrite;
  }
  return {
    totals,
    messages: [...counted.values()],
    notes: {
      ...notes,
      messagesCounted: counted.size,
      repeatedRowsDropped: notes.rowsSeen - notes.rowsUnattributable - counted.size,
      filesWithoutFinalNewline: withoutFinalNewline,
    },
  };
}

/**
 * Claude Code's all-time counts by the second route. Per model and kind: the larger of the cache's
 * lifetime count and the transcript rows from before the cache's last day, plus the rows from that
 * day on. A model the cache does not know has only rows; a model with no rows has only its
 * lifetime count. Without a usable cache this is just the transcripts.
 */
async function recomputeClaudeAllTime(home, claude) {
  const lifetime = await readLifetime(home);
  if (lifetime === null) {
    return { totals: { ...claude.totals }, notes: { cache: "none" } };
  }
  const byModel = new Map();
  let rowsBefore = 0;
  let rowsFrom = 0;
  for (const { model, day, kinds } of claude.messages) {
    const entry = byModel.get(model) ?? { before: [0, 0, 0, 0], from: [0, 0, 0, 0] };
    const isBefore = day < lifetime.computedThrough;
    if (isBefore) rowsBefore += 1;
    else rowsFrom += 1;
    const bucket = isBefore ? entry.before : entry.from;
    for (let index = 0; index < KINDS.length; index += 1) bucket[index] += kinds[index];
    byModel.set(model, entry);
  }

  const totals = zeroTotals();
  for (const model of new Set([...byModel.keys(), ...lifetime.byModel.keys()])) {
    const entry = byModel.get(model) ?? { before: [0, 0, 0, 0], from: [0, 0, 0, 0] };
    const life = lifetime.byModel.get(model) ?? [0, 0, 0, 0];
    KINDS.forEach((kind, index) => {
      totals[kind] += Math.max(life[index], entry.before[index]) + entry.from[index];
    });
  }
  return {
    totals,
    notes: {
      cache: "used",
      computedThrough: lifetime.computedThrough,
      modelsInCache: lifetime.byModel.size,
      rowsBefore,
      rowsFrom,
    },
  };
}

/** The lifetime counts per model in stats-cache.json, or null when it is missing or not version 5. */
async function readLifetime(home) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(join(home, ".claude", "stats-cache.json"), "utf8"));
  } catch {
    return null;
  }
  if (
    !isObject(parsed) ||
    parsed.version !== STATS_CACHE_VERSION ||
    typeof parsed.lastComputedDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(parsed.lastComputedDate)
  ) {
    return null;
  }
  const byModel = new Map();
  const usageByModel = isObject(parsed.modelUsage) ? Object.entries(parsed.modelUsage) : [];
  for (const [model, entry] of usageByModel) {
    if (!isObject(entry)) continue;
    byModel.set(
      model,
      [
        entry.inputTokens,
        entry.outputTokens,
        entry.cacheReadInputTokens,
        entry.cacheCreationInputTokens,
      ].map((value) => Math.round(countOf(value))),
    );
  }
  return { computedThrough: parsed.lastComputedDate, byModel };
}

/** The calendar day of an instant in this machine's time zone, as YYYY-MM-DD. */
function localDay(at) {
  const month = String(at.getMonth() + 1).padStart(2, "0");
  const day = String(at.getDate()).padStart(2, "0");
  return `${at.getFullYear()}-${month}-${day}`;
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
  /** Each session's final total, by the id its first session_meta gives (the file name if none). */
  const sessions = new Map();
  let withoutFinalNewline = 0;

  for (const file of files) {
    if (await lacksFinalNewline(file)) withoutFinalNewline += 1;
    let last = null;
    let reset = false;
    let sessionId = null;
    /** What a forked session's total took over from its parent. */
    let inherited = NO_TOKENS;
    let forked = false;
    let copyEndsAt = null;
    let answered = true;
    for await (const text of linesOf(file)) {
      let record;
      try {
        record = JSON.parse(text);
      } catch {
        continue;
      }
      const payload = isObject(record) ? record.payload : null;
      if (
        sessionId === null &&
        isObject(payload) &&
        record.type === "session_meta" &&
        typeof payload.id === "string" &&
        payload.id !== ""
      ) {
        sessionId = payload.id;
        forked = typeof payload.forked_from_id === "string" && payload.forked_from_id !== "";
        if (forked) copyEndsAt = Date.parse(record.timestamp) + FORK_COPY_MS;
        answered = !(forked && isObject(payload.history_base));
      }
      if (record?.type === "token_usage_record") answered = true;
      if (
        isObject(payload) &&
        payload.type === "thread_settings_applied" &&
        copyEndsAt !== null &&
        payload.thread_id === sessionId
      ) {
        // The first of these in a fork ends the lines that an older Codex copies from the parent.
        if (last !== null && Date.parse(record.timestamp) <= copyEndsAt) inherited = last;
        copyEndsAt = null;
      }
      if (!isObject(payload) || record.type !== "event_msg" || payload.type !== "token_count") {
        continue;
      }
      const total = isObject(payload.info) ? payload.info.total_token_usage : null;
      if (!isObject(total) || typeof record.timestamp !== "string") continue;
      if (Number.isNaN(Date.parse(record.timestamp))) continue;
      const current = codexCounts(total);
      if (last === null && forked) {
        inherited = answered ? totalBefore(current, payload.info.last_token_usage) : current;
      }
      if (last !== null && isLower(current, last)) {
        reset = true;
        inherited = NO_TOKENS;
      }
      last = current;
    }
    if (last === null) continue;
    notes.sessionsCounted += 1;
    if (reset) notes.sessionsWithCounterReset += 1;
    const own = minus(last, inherited);
    const fresh = Math.max(0, own.input - own.cached);
    totals.inputTokens += fresh;
    totals.outputTokens += own.output;
    totals.cacheReadTokens += own.cached;
    totals.cacheWriteTokens += own.cacheWrite;
    const id = sessionId ?? basename(file, ".jsonl");
    const whole =
      fresh + own.output + own.cached + own.cacheWrite + inherited.input + inherited.output;
    sessions.set(id, (sessions.get(id) ?? 0) + whole);
  }
  return {
    totals,
    sessions,
    notes: { ...notes, filesWithoutFinalNewline: withoutFinalNewline },
  };
}

/**
 * The tokens Codex's own thread list adds beyond the rollout files, by the second route. Codex
 * deletes old rollout files but keeps each thread's total in state_N.sqlite (the highest N), with
 * no split into kinds. Per session id the larger of the thread's total and the rollout's final
 * total counts, so a thread adds how far its total exceeds the rollout's (all of it with no file).
 * The four kinds are the rollouts' own, proved above; only this part has no kinds.
 */
async function recomputeCodexAllTime(home, codex) {
  const threads = await readCodexThreads(home);
  const totals = { totalOnlyTokens: 0 };
  if (threads === null) return { totals, notes: { state: "none" } };
  let withoutRollout = 0;
  let withoutThread = 0;
  for (const id of new Set([...threads.keys(), ...codex.sessions.keys()])) {
    const thread = threads.get(id) ?? 0;
    const rollout = codex.sessions.get(id) ?? 0;
    if (thread > 0 && rollout === 0) withoutRollout += 1;
    if (thread === 0 && rollout > 0) withoutThread += 1;
    totals.totalOnlyTokens += Math.max(0, thread - rollout);
  }
  return {
    totals,
    notes: {
      state: "used",
      threadsWithTokens: threads.size,
      threadsWithoutRollout: withoutRollout,
      rolloutsWithoutThread: withoutThread,
    },
  };
}

/** Each thread's `tokens_used` by id from the highest-numbered state_N.sqlite, or null if unusable. */
async function readCodexThreads(home) {
  const folder = join(home, ".codex");
  let names;
  try {
    names = (await readdir(folder)).filter((name) => /^state_\d+\.sqlite$/.test(name));
  } catch {
    return null;
  }
  const newest = names.sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))[0];
  if (newest === undefined) return null;
  const { DatabaseSync } = await import("node:sqlite");

  for (let attempt = 0; ; attempt += 1) {
    try {
      const db = new DatabaseSync(join(folder, newest), { readOnly: true });
      try {
        const columns = new Set(
          db
            .prepare("PRAGMA table_info(threads)")
            .all()
            .map((column) => column.name),
        );
        if (!["id", "tokens_used"].every((column) => columns.has(column))) return null;
        const threads = new Map();
        for (const row of db.prepare("SELECT id, tokens_used FROM threads").iterate()) {
          if (typeof row.id === "string" && typeof row.tokens_used === "number") {
            if (row.tokens_used > 0) threads.set(row.id, Math.round(row.tokens_used));
          }
        }
        return threads;
      } finally {
        db.close();
      }
    } catch (error) {
      if (attempt >= BUSY_RETRIES || !isBusy(error)) throw error;
      await delay(BUSY_RETRY_DELAY_MS);
    }
  }
}

const NO_TOKENS = { input: 0, cached: 0, output: 0, cacheWrite: 0 };
/** How long after its first line a fork may still be writing the lines it copies. */
const FORK_COPY_MS = 10_000;

function codexCounts(usage) {
  return {
    input: countOf(usage.input_tokens),
    cached: countOf(usage.cached_input_tokens),
    output: countOf(usage.output_tokens),
    cacheWrite: countOf(usage.cache_write_input_tokens),
  };
}

function minus(total, part) {
  return {
    input: total.input - part.input,
    cached: total.cached - part.cached,
    output: total.output - part.output,
    cacheWrite: total.cacheWrite - part.cacheWrite,
  };
}

/** A fork's first total without its last turn: the parent's. Nothing when that turn is unknown. */
function totalBefore(current, lastTurn) {
  if (!isObject(lastTurn) || typeof lastTurn.input_tokens !== "number") return NO_TOKENS;
  const turn = codexCounts(lastTurn);
  return isLower(current, turn) ? NO_TOKENS : minus(current, turn);
}

function isLower(current, last) {
  return (
    current.input < last.input ||
    current.cached < last.cached ||
    current.output < last.output ||
    current.cacheWrite < last.cacheWrite
  );
}

/**
 * OpenCode's counts: every assistant row of `session_message` (OpenCode 2.x), plus the assistant
 * rows of the early `message` table whose id is not among them. OpenCode copied the early messages
 * into the newer table under the same ids, so a message found in both is counted once, from the
 * newer row. Reasoning is part of the output count, as in both generations of the app's reader.
 */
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
    let skipped = 0;
    try {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const tables = new Set(
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .all()
            .map((table) => table.name),
        );
        const newer = new Map();
        if (tables.has("session_message")) {
          const statement = db.prepare(
            "SELECT id, session_id, time_created, time_updated, data FROM session_message WHERE type = 'assistant'",
          );
          for (const row of statement.iterate()) {
            const parsed = opencodeTokens(row, { needsRole: false });
            if (parsed === "ignored") continue;
            if (parsed === "unreadable") {
              skipped += 1;
              continue;
            }
            newer.set(row.id, parsed);
          }
        }
        let earlyOnly = 0;
        if (tables.has("message")) {
          const statement = db.prepare(
            "SELECT id, session_id, time_created, time_updated, data FROM message",
          );
          for (const row of statement.iterate()) {
            const parsed = opencodeTokens(row, { needsRole: true });
            if (parsed === "ignored") continue;
            if (parsed === "unreadable") {
              skipped += 1;
              continue;
            }
            if (newer.has(row.id)) continue;
            earlyOnly += 1;
            for (const kind of KINDS) totals[kind] += parsed[kind];
          }
        }
        for (const parsed of newer.values()) for (const kind of KINDS) totals[kind] += parsed[kind];
        return {
          totals,
          notes: {
            databases: 1,
            messagesCounted: newer.size + earlyOnly,
            messagesInNewerTable: newer.size,
            messagesInEarlyTableOnly: earlyOnly,
            messagesSkipped: skipped,
          },
        };
      } finally {
        db.close();
      }
    } catch (error) {
      if (attempt >= BUSY_RETRIES || !isBusy(error)) throw error;
      await delay(BUSY_RETRY_DELAY_MS);
    }
  }
}

/**
 * The four counts of one OpenCode message row, or why the row does not count. The early table's
 * rows say `role`; the newer table's rows are chosen by their `type` column instead.
 */
function opencodeTokens(row, { needsRole }) {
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
  if (!isObject(record) || (needsRole && record.role !== "assistant") || !isObject(record.tokens)) {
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
    // Codex's all-time total also holds threads whose rollout files are gone, which are a total with
    // no split, so it exceeds its four kinds by exactly that part.
    const codexAmounts = bySource.get("codex");
    tools[CODEX_ALL_TIME] = {
      totals: {
        totalOnlyTokens:
          (codexAmounts?.totalTokens ?? 0) -
          KINDS.reduce((sum, kind) => sum + (codexAmounts?.[kind] ?? 0), 0),
      },
      notes: {},
    };
    // The tool's all-time amounts also hold Claude Code's older history, which has no messages.
    // The days the app draws hold only messages it read, so they are what the transcripts must match.
    tools[ALL_TIME] = { totals: { ...tools.claude_code.totals }, notes: {} };
    for (const kind of KINDS) {
      tools.claude_code.totals[kind] = summary.byDay.reduce(
        (sum, day) => sum + (day.bySource.claude_code?.[kind] ?? 0),
        0,
      );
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
  const pairsFor = (tool, key, kinds = KINDS) =>
    kinds.map((kind) => {
      const low = Math.min(recomputedBefore[key].totals[kind], recomputedAfter[key].totals[kind]);
      const high = Math.max(recomputedBefore[key].totals[kind], recomputedAfter[key].totals[kind]);
      const appValue = app.tools[key].totals[kind];
      const offBy = appValue < low ? appValue - low : appValue > high ? appValue - high : 0;
      return {
        tool,
        kind,
        recomputedLow: low,
        recomputedHigh: high,
        app: appValue,
        offBy,
        match: offBy === 0,
      };
    });
  const pairs = TOOLS.flatMap((tool) => pairsFor(tool, tool));
  const allTimePairs = [
    ...pairsFor("claude_code", ALL_TIME),
    ...pairsFor("codex", CODEX_ALL_TIME, ["totalOnlyTokens"]),
  ];
  return {
    ok: [...pairs, ...allTimePairs].every((pair) => pair.match),
    homeChangedDuringCheck: changed,
    pairs,
    allTimePairs,
    skipped: ["antigravity"],
    notes: {
      claude_code: recomputedAfter.claude_code.notes,
      claude_code_all_time: recomputedAfter[ALL_TIME].notes,
      codex: recomputedAfter.codex.notes,
      codex_all_time: recomputedAfter[CODEX_ALL_TIME].notes,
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
  const allTime = report.notes.claude_code_all_time;
  if (allTime.cache === "used") {
    lines.push(
      "",
      `claude_code all time: per model, the larger of the lifetime in stats-cache.json and the rows before ${allTime.computedThrough}, plus the rows from that day on`,
      ...renderAllTime(report, "claude_code"),
    );
  }
  const codexAllTime = report.notes.codex_all_time;
  if (codexAllTime.state === "used") {
    lines.push(
      "",
      "codex all time: per thread, how far tokens_used in state_N.sqlite exceeds the rollout's final total (tokens with no split)",
      ...renderAllTime(report, "codex"),
    );
  }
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
    ...(allTime.cache === "used"
      ? [
          `claude_code all time: ${allTime.modelsInCache} models in stats-cache.json, ${allTime.rowsBefore} rows before ${allTime.computedThrough}, ${allTime.rowsFrom} rows from that day on`,
        ]
      : ["claude_code all time: no usable stats-cache.json, so it equals the per-message figures"]),
    `codex: ${codex.files} files, ${codex.sessionsCounted} sessions counted, ${codex.sessionsWithCounterReset} with a counter reset`,
    ...(codexAllTime.state === "used"
      ? [
          `codex all time: ${codexAllTime.threadsWithTokens} threads with tokens in state_N.sqlite, ${codexAllTime.threadsWithoutRollout} without a rollout file, ${codexAllTime.rolloutsWithoutThread} rollouts without a thread`,
        ]
      : ["codex all time: no usable state_N.sqlite, so it equals the rollouts' totals"]),
    `opencode: ${opencode.databases} database, ${opencode.messagesCounted} messages counted${opencode.messagesInNewerTable === undefined ? "" : ` (${opencode.messagesInNewerTable} in the newer table, ${opencode.messagesInEarlyTableOnly} only in the early one)`}, ${opencode.messagesSkipped} unreadable`,
    `antigravity: no local token records, skipped`,
    `app log warnings during the scan: ${appWarnings}`,
  );
  if (report.homeChangedDuringCheck) {
    lines.push(
      "a tool wrote to its records during the check, so the app's total only has to fall between the two recomputes",
    );
  }
  const differing = [...report.pairs, ...report.allTimePairs].filter((pair) => !pair.match).length;
  lines.push(
    differing === 0 ? "result: every pair matches" : `result: ${differing} pair(s) differ`,
  );
  return `${lines.join("\n")}\n`;
}

/** One tool's all-time rows as a small table; Claude Code's has the cache's own lifetime beside it. */
function renderAllTime(report, tool) {
  const lifetime = tool === "claude_code" ? report.reported?.claude_code : undefined;
  const header = ["tokens", "recomputed", "app", "off by"];
  if (lifetime !== undefined) header.push("lifetime in cache");
  const rows = report.allTimePairs
    .filter((pair) => pair.tool === tool)
    .map((pair) => {
      const cells = [
        KIND_LABELS[pair.kind],
        pair.recomputedLow === pair.recomputedHigh
          ? String(pair.recomputedLow)
          : `${pair.recomputedLow}-${pair.recomputedHigh}`,
        String(pair.app),
        String(pair.offBy),
      ];
      return lifetime === undefined ? cells : [...cells, String(lifetime[pair.kind])];
    });
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => (row[column] ?? "").length)),
  );
  const line = (cells) =>
    cells
      .map((cell, column) =>
        column === 0 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]),
      )
      .join("  ")
      .trimEnd();
  return [line(header), line(widths.map((width) => "-".repeat(width))), ...rows.map(line)];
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
  const statsCache = join(home, ".claude", "stats-cache.json");
  const states = (await readdir(join(home, ".codex")).catch(() => []))
    .filter((name) => /^state_\d+\.sqlite$/.test(name))
    .flatMap((name) => [join(home, ".codex", name), join(home, ".codex", `${name}-wal`)]);
  const hash = createHash("sha1");
  for (const file of [...claude, ...codex, statsCache, ...states, database, `${database}-wal`]) {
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
