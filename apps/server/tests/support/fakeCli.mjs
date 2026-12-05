// Stand-in for a provider CLI. Usage: node fakeCli.mjs <transcript.ndjson>
//
// Plays the records of a transcript in order: "expect_outbound" waits for the next line the
// adapter writes to stdin and compares it with matchFrame, "emit_inbound" writes a frame to
// stdout, "emit_stderr" writes text to stderr, "runtime_exit" exits with the given code.
// Exit codes: 0 after the transcript played and stdin ended, 97 on a mismatch (the reason is
// written to stderr), 2 when the transcript itself is unusable.
import { readFileSync } from "node:fs";
import process from "node:process";

import { matchFrame } from "./transcriptMatch.mjs";

const MISMATCH_EXIT_CODE = 97;
const INVALID_EXIT_CODE = 2;
const RECORD_TYPES = new Set([
  "transcript_start",
  "expect_outbound",
  "emit_inbound",
  "emit_stderr",
  "runtime_exit",
]);

process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

main().catch((error) => {
  process.stderr.write(`fakeCli failed: ${error instanceof Error ? error.stack : error}\n`, () =>
    process.exit(INVALID_EXIT_CODE),
  );
});

async function main() {
  const transcriptPath = process.argv[2];
  if (transcriptPath === undefined) {
    await exitWith(INVALID_EXIT_CODE, "usage: node fakeCli.mjs <transcript.ndjson>\n");
  }
  let entries;
  try {
    entries = loadEntries(transcriptPath);
  } catch (error) {
    await exitWith(INVALID_EXIT_CODE, `TRANSCRIPT INVALID: ${error.message}\n`);
  }
  const stdin = readLines(process.stdin);

  for (const entry of entries) {
    const { record } = entry;
    if (record.type === "expect_outbound") {
      await expectOutbound(entry, stdin);
    } else if (record.type === "emit_inbound") {
      await write(process.stdout, `${JSON.stringify(record.frame)}\n`);
    } else if (record.type === "emit_stderr") {
      await write(process.stderr, record.text);
    } else if (record.type === "runtime_exit") {
      await exitWith(record.code);
    }
  }
  await stdin.ended;
  await exitWith(0);
}

async function expectOutbound(entry, stdin) {
  const line = await stdin.next();
  if (line === null) {
    await mismatch(entry, "stdin ended before the expected frame arrived");
  }
  let actual;
  try {
    actual = JSON.parse(line);
  } catch {
    await mismatch(entry, `the line written to stdin is not JSON: ${truncate(line)}`);
  }
  const difference = matchFrame(entry.record.frame, actual);
  if (difference !== null) await mismatch(entry, difference);
}

async function mismatch(entry, detail) {
  const label = entry.record.label ?? entry.record.type;
  await exitWith(
    MISMATCH_EXIT_CODE,
    `TRANSCRIPT MISMATCH at record ${entry.number} (${label}): ${detail}\n`,
  );
}

async function exitWith(code, message) {
  if (message !== undefined) await write(process.stderr, message);
  process.exit(code);
}

function write(stream, text) {
  return new Promise((resolve) => {
    stream.write(text, () => resolve());
  });
}

function truncate(text) {
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

/** One entry per non-blank line; `number` is the 1-based line number in the transcript file. */
function loadEntries(transcriptPath) {
  const entries = [];
  const lines = readFileSync(transcriptPath, "utf8").split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index];
    if (text.trim() === "") continue;
    const number = index + 1;
    let record;
    try {
      record = JSON.parse(text);
    } catch {
      throw new Error(`record ${number} is not valid JSON`);
    }
    const problem = describeInvalidRecord(record, entries.length === 0);
    if (problem !== null) throw new Error(`record ${number}: ${problem}`);
    entries.push({ number, record });
  }
  if (entries.length === 0) throw new Error("the transcript is empty");
  return entries;
}

function describeInvalidRecord(record, isFirst) {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    return "record is not an object";
  }
  if (!RECORD_TYPES.has(record.type)) return `unknown record type ${JSON.stringify(record.type)}`;
  if (isFirst && record.type !== "transcript_start") {
    return "the first record must be transcript_start";
  }
  if (!isFirst && record.type === "transcript_start") {
    return "transcript_start is only allowed as the first record";
  }
  if (
    (record.type === "expect_outbound" || record.type === "emit_inbound") &&
    !Object.hasOwn(record, "frame")
  ) {
    return `${record.type} needs a frame`;
  }
  if (record.type === "emit_stderr" && typeof record.text !== "string") {
    return "emit_stderr needs a text string";
  }
  if (record.type === "runtime_exit" && !Number.isInteger(record.code)) {
    return "runtime_exit needs an integer code";
  }
  return null;
}

/** Buffers complete lines from a stream; next() resolves null once the stream has ended. */
function readLines(stream) {
  const queued = [];
  const waiting = [];
  let partial = "";
  let isEnded = false;
  let resolveEnded;
  const ended = new Promise((resolve) => {
    resolveEnded = resolve;
  });

  const deliver = (line) => {
    const waiter = waiting.shift();
    if (waiter === undefined) queued.push(line);
    else waiter(line);
  };
  const finish = () => {
    if (isEnded) return;
    isEnded = true;
    if (partial !== "") deliver(partial);
    partial = "";
    for (const waiter of waiting.splice(0)) waiter(null);
    resolveEnded();
  };

  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    partial += chunk;
    let newline = partial.indexOf("\n");
    while (newline >= 0) {
      const line = partial.slice(0, newline);
      partial = partial.slice(newline + 1);
      deliver(line.endsWith("\r") ? line.slice(0, -1) : line);
      newline = partial.indexOf("\n");
    }
  });
  stream.on("end", finish);
  stream.on("close", finish);
  stream.on("error", finish);

  return {
    ended,
    next() {
      const line = queued.shift();
      if (line !== undefined) return Promise.resolve(line);
      if (isEnded) return Promise.resolve(null);
      return new Promise((resolve) => waiting.push(resolve));
    },
  };
}
