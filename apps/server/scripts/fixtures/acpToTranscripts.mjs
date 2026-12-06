// Turns the agy / opencode captures in docs/research/fixtures/agy into replay transcripts for
// the ACP adapter (apps/server/tests/fixtures/acp). Plain ESM, no dependencies.
//
// Usage: node apps/server/scripts/fixtures/acpToTranscripts.mjs
//
// A capture record is {t, dir: "note" | "c2a" | "a2c", msg}. c2a (client to agent) frames become
// expect_outbound records, a2c frames become emit_inbound records. Only values that legitimately
// differ between the capture and the adapter are replaced: the ids the adapter mints (renumbered
// from 1 per process), the client name/title/version, and the session cwd. Everything else is
// kept byte for byte. Hand-written scenarios the captures lack are marked synthetic.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const CAPTURES = join(ROOT, "docs", "research", "fixtures", "agy");
const OUT = join(ROOT, "apps", "server", "tests", "fixtures", "acp");

const AGY_VERSION = "1.5.25";
const OPENCODE_VERSION = "2.4.5";
const SESSION_METHODS = new Set(["session/new", "session/resume", "session/load", "session/fork"]);

const captureCache = new Map();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function capture(name) {
  if (!captureCache.has(name)) {
    const text = readFileSync(join(CAPTURES, `${name}.ndjson`), "utf8");
    captureCache.set(
      name,
      text
        .split(/\r?\n/)
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line)),
    );
  }
  return captureCache.get(name);
}

/** Inclusive list of capture row indexes. */
function span(from, to) {
  return Array.from({ length: to - from + 1 }, (_, offset) => from + offset);
}

function rows(name, ...groups) {
  const records = capture(name);
  return groups.flat().map((index) => {
    const record = records[index];
    if (record === undefined || record.dir === "note") {
      throw new Error(`${name}: row ${index} is not a protocol frame`);
    }
    return { dir: record.dir, msg: clone(record.msg) };
  });
}

/** Rows of one session in a capture shared by several: its frames plus the listed extra rows. */
function sessionRows(name, sessionId, extra) {
  const records = capture(name);
  const keptRequests = new Set();
  const picked = [];
  records.forEach((record, index) => {
    if (record.dir === "note") return;
    const msg = record.msg;
    const isRequest = record.dir === "c2a" && msg.method !== undefined && msg.id !== undefined;
    const own = extra.includes(index) || msg.params?.sessionId === sessionId;
    const answers = msg.method === undefined && msg.id !== undefined && keptRequests.has(msg.id);
    if (own || answers) {
      if (isRequest) keptRequests.add(msg.id);
      picked.push({ dir: record.dir, msg: clone(msg) });
    }
  });
  return picked;
}

function renumber(entries) {
  const ids = new Map();
  let next = 1;
  for (const entry of entries) {
    const { msg } = entry;
    if (entry.dir === "c2a" && msg.method !== undefined && msg.id !== undefined) {
      ids.set(msg.id, next);
      msg.id = next;
      next += 1;
    } else if (entry.dir === "a2c" && msg.method === undefined && typeof msg.id === "number") {
      const mapped = ids.get(msg.id);
      if (mapped === undefined) throw new Error(`response ${msg.id} has no request in this slice`);
      msg.id = mapped;
    }
  }
  return entries;
}

function withPlaceholders(msg) {
  if (msg.method === "initialize") {
    msg.params.clientInfo = { name: "<string>", title: "<string>", version: "<string>" };
  } else if (SESSION_METHODS.has(msg.method)) {
    msg.params.cwd = "<string>";
  }
  return msg;
}

function toRecords(entries) {
  return renumber(entries).map((entry) =>
    entry.dir === "c2a"
      ? { type: "expect_outbound", frame: withPlaceholders(entry.msg) }
      : { type: "emit_inbound", frame: entry.msg },
  );
}

function transcript({
  scenario,
  source,
  provider = "acp",
  cliVersion,
  synthetic = false,
  records,
}) {
  const metadata = { source, converter: "apps/server/scripts/fixtures/acpToTranscripts.mjs" };
  if (synthetic) metadata.synthetic = true;
  return [{ type: "transcript_start", provider, cliVersion, scenario, metadata }, ...records];
}

function write(name, records) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${name}.ndjson`), records.map((r) => `${JSON.stringify(r)}\n`).join(""));
}

function derived(name, source, entries, cliVersion = AGY_VERSION) {
  write(name, transcript({ scenario: name, source, cliVersion, records: toRecords(entries) }));
}

function synthetic(name, source, build, cliVersion = AGY_VERSION) {
  const records = build();
  write(name, transcript({ scenario: name, source, cliVersion, synthetic: true, records }));
}

const PLAIN = "plain-prompt-and-config";
const PERMISSION = "permission-roundtrip";
const STRICT = "permission-reject-strict";
const CANCEL = "cancel-midturn";
const RESUME = "resume-and-prompt";
const LOAD = "load-replay-list-fork-close";
const CONCURRENT = "concurrent-sessions-and-system-prompt-append";
const QUOTA = "quota-exhausted-gemini";

derived(
  "init-session-new",
  "init-session-new-cold.ndjson",
  rows("init-session-new-cold", span(1, 6)),
);

derived(PLAIN, `${PLAIN}.ndjson`, rows(PLAIN, span(1, 4), span(6, 10), span(37, 49)));

derived("plain-config-only", `${PLAIN}.ndjson`, rows(PLAIN, span(1, 4), span(6, 10)));

derived(
  PERMISSION,
  `${PERMISSION}.ndjson`,
  rows(PERMISSION, span(1, 9), span(11, 23), span(33, 37), [39], span(40, 46)),
);

derived(STRICT, `${STRICT}.ndjson`, rows(STRICT, span(1, 9), span(11, 24), span(26, 34)));

// The capture answered the pending permission after sending the next prompt. The adapter answers
// it at cancel time, so that one frame moves to just after session/cancel.
derived(
  CANCEL,
  `${CANCEL}.ndjson`,
  rows(
    CANCEL,
    span(1, 9),
    span(11, 63),
    [65, 66, 67],
    span(69, 73),
    [75, 81],
    span(76, 78),
    [80],
    span(82, 84),
  ),
);

derived(RESUME, `${RESUME}.ndjson`, rows(RESUME, span(1, 21)));

derived("fork-session", `${LOAD}.ndjson`, rows(LOAD, span(1, 2), span(18, 19)));

derived("resume-unknown-session", `${LOAD}.ndjson`, rows(LOAD, span(1, 2), span(24, 25)));

derived("concurrent-session-with-system-prompt", `${CONCURRENT}.ndjson`, [
  ...rows(CONCURRENT, span(1, 2)),
  ...sessionRows(CONCURRENT, "b84c0fd7-c2e2-4368-a9ee-2f8c541ee4f5", [3, 12]),
]);

derived("concurrent-session-plain", `${CONCURRENT}.ndjson`, [
  ...rows(CONCURRENT, span(1, 2)),
  ...sessionRows(CONCURRENT, "40eb8e99-0e63-459c-b027-9020f6c7c98d", [4, 5]),
]);

derived(QUOTA, `${QUOTA}.ndjson`, rows(QUOTA, span(1, 9), span(11, 19)));

derived(
  "opencode-handshake",
  "opencode-handshake.ndjson",
  rows("opencode-handshake", span(1, 5)),
  OPENCODE_VERSION,
);

// ---- synthetic scenarios -------------------------------------------------------------------

function prefix() {
  return toRecords(rows(PLAIN, span(1, 4), span(6, 10), [37]));
}

synthetic("crash-midturn", `${PLAIN}.ndjson`, () => [
  ...prefix(),
  ...emits(rows(PLAIN, [47])),
  { type: "emit_stderr", text: "fatal: connection reset token=abc123secret\n" },
  { type: "runtime_exit", code: 3 },
]);

synthetic("unanswered-prompt", `${PLAIN}.ndjson`, () => [...prefix(), ...emits(rows(PLAIN, [47]))]);

synthetic("prompt-auth-error", `${PLAIN}.ndjson`, () => [
  ...prefix(),
  {
    type: "emit_inbound",
    frame: { jsonrpc: "2.0", id: 5, error: { code: -32000, message: "authentication required" } },
  },
]);

synthetic("startup-crash", `${PLAIN}.ndjson`, () => [
  ...toRecords(rows(PLAIN, [1])),
  { type: "emit_stderr", text: "panic: cannot start api_key=sk-abcdef0123456789abcdef\n" },
  { type: "runtime_exit", code: 5 },
]);

synthetic("mode-auto", "init-session-new-cold.ndjson", () => {
  const setup = rows("init-session-new-cold", span(1, 6));
  const options = clone(setup[3].msg.result.configOptions);
  options.find((option) => option.id === "mode").currentValue = "auto";
  const sessionId = setup[3].msg.result.sessionId;
  const change = [
    {
      dir: "c2a",
      msg: {
        jsonrpc: "2.0",
        id: 99,
        method: "session/set_config_option",
        params: { sessionId, configId: "mode", value: "auto" },
      },
    },
    { dir: "a2c", msg: { jsonrpc: "2.0", id: 99, result: { configOptions: options } } },
  ];
  return toRecords([...setup.slice(0, 4), ...change]);
});

synthetic("startup-stall", `${PLAIN}.ndjson`, () => toRecords(rows(PLAIN, [1])));

synthetic("noisy-handshake", "init-session-new-cold.ndjson", () => {
  const records = toRecords(rows("init-session-new-cold", span(1, 6)));
  const [initialize, ...rest] = records;
  return [
    initialize,
    { type: "emit_inbound", frame: "this frame is a string, not an object" },
    { type: "emit_inbound", frame: [1, 2, 3] },
    ...rest,
  ];
});

synthetic("set-model-midsession", `${PLAIN}.ndjson`, () => {
  const setup = rows(PLAIN, span(1, 4), span(6, 10));
  const lastOptions = clone(setup[setup.length - 1].msg.result.configOptions);
  const model = lastOptions.find((option) => option.id === "model");
  model.currentValue = "gemini-4-carbon";
  const sessionId = setup[3].msg.result.sessionId;
  const change = [
    {
      dir: "c2a",
      msg: {
        jsonrpc: "2.0",
        id: 99,
        method: "session/set_config_option",
        params: { sessionId, configId: "model", value: "gemini-4-carbon" },
      },
    },
    { dir: "a2c", msg: { jsonrpc: "2.0", id: 99, result: { configOptions: lastOptions } } },
  ];
  return toRecords([...setup, ...change, ...rows(PLAIN, span(37, 49))]);
});

synthetic("late-permission-request", `${PERMISSION}.ndjson`, () => {
  const plain = toRecords(rows(PLAIN, span(1, 4), span(6, 10), span(37, 49)));
  const sessionId = rows(PLAIN, [4])[0].msg.result.sessionId;
  const late = rows(PERMISSION, [37])[0].msg;
  late.params.sessionId = sessionId;
  late.id = "9";
  return [
    ...plain,
    { type: "emit_inbound", frame: late },
    {
      type: "expect_outbound",
      label: "late permission request is cancelled",
      frame: { jsonrpc: "2.0", id: "9", result: { outcome: { outcome: "cancelled" } } },
    },
  ];
});

synthetic("load-without-resume", `${LOAD}.ndjson`, () => {
  const entries = rows(LOAD, span(1, 12));
  const init = entries[1].msg.result.agentCapabilities;
  delete init.sessionCapabilities.resume;
  delete init.session_capabilities.resume;
  return toRecords(entries);
});

synthetic("mcp-http-only", "init-session-new-cold.ndjson", () => {
  const records = toRecords(rows("init-session-new-cold", span(1, 6)));
  records[2].frame.params.mcpServers = [
    {
      type: "http",
      name: "chorus-team",
      url: "http://127.0.0.1:43123/mcp/team/tok1",
      headers: [{ name: "X-Test", value: "1" }],
    },
  ];
  return records;
});

synthetic("startup-exit-after-new", "init-session-new-cold.ndjson", () => [
  ...toRecords(rows("init-session-new-cold", span(1, 4))),
  {
    type: "emit_stderr",
    text: "fatal: died right after session/new api_key=sk-abcdef0123456789abcdef\n",
  },
  { type: "runtime_exit", code: 5 },
]);

synthetic("cancel-answers-end-turn", `${PLAIN}.ndjson`, () => {
  const sessionId = rows(PLAIN, [4])[0].msg.result.sessionId;
  const completedTool = rows(PERMISSION, [19, 20]).map((entry) => {
    entry.msg.params.sessionId = sessionId;
    return entry;
  });
  const openTool = rows(PERMISSION, [35]).map((entry) => {
    entry.msg.params.sessionId = sessionId;
    return entry;
  });
  return [
    ...prefix(),
    ...emits(completedTool),
    ...emits(openTool),
    ...emits(rows(PLAIN, [47])),
    {
      type: "expect_outbound",
      label: "session/cancel before end_turn response",
      frame: { jsonrpc: "2.0", method: "session/cancel", params: { sessionId } },
    },
    {
      type: "emit_inbound",
      frame: { jsonrpc: "2.0", id: 5, result: { stopReason: "end_turn" } },
    },
  ];
});

function emits(entries) {
  return entries.map((entry) => ({ type: "emit_inbound", frame: entry.msg }));
}

process.stdout.write(`wrote transcripts to ${OUT}\n`);
