import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { URL } from "node:url";

const sources = new URL("../../../../docs/research/fixtures/codex/", import.meta.url);
const output = new URL("../../tests/fixtures/codex/", import.meta.url);
const files = readdirSync(sources)
  .filter((name) => name.endsWith(".ndjson"))
  .sort();
const captures = new Map(
  files.map((name) => [
    name.slice(0, 2),
    {
      name,
      records: readFileSync(new URL(name, sources), "utf8")
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line)),
    },
  ]),
);
const CLIENT = { name: "chorus", title: "Chorus", version: "<string>" };
const INITIALIZE = {
  clientInfo: CLIENT,
  capabilities: {
    experimentalApi: true,
    optOutNotificationMethods: [
      "mcpServer/startupStatus/updated",
      "hook/started",
      "hook/completed",
    ],
  },
};
const APPROVALS = {
  plan: ["never", "read-only", { type: "readOnly", networkAccess: false }],
  ask: ["untrusted", "read-only", { type: "readOnly", networkAccess: false }],
  edits: [
    "on-request",
    "workspace-write",
    {
      type: "workspaceWrite",
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    },
  ],
  full: [
    {
      granular: {
        sandbox_approval: false,
        rules: false,
        skill_approval: false,
        request_permissions: false,
        mcp_elicitations: true,
      },
    },
    "danger-full-access",
    { type: "dangerFullAccess" },
  ],
};
const MODEL = "gpt-6-luna";
const THREAD = "01a246ed-42cf-7901-ac90-6d12094f73f0";
const AUTH_ERROR = "Chorus does not handle credentials, sign-in, credits, or purchases for Codex.";

mkdirSync(output, { recursive: true });

function threadOptions(mode) {
  const [approvalPolicy, sandbox] = APPROVALS[mode];
  return {
    cwd: "<string>",
    model: MODEL,
    approvalPolicy,
    approvalsReviewer: "user",
    sandbox,
    config: { model_reasoning_effort: "low" },
  };
}

function turnOptions(mode, model = MODEL) {
  const [approvalPolicy, , sandboxPolicy] = APPROVALS[mode];
  return {
    model,
    approvalPolicy,
    approvalsReviewer: "user",
    sandboxPolicy,
    clientUserMessageId: "<uuid>",
  };
}

function include(source, first, last = first) {
  const capture = captures.get(source);
  if (capture === undefined) throw new Error(`Missing capture ${source}`);
  return capture.records
    .filter(({ seq }) => seq >= first && seq <= last)
    .map((record) => ({ source: capture.name, record }));
}

const outbound = (frame, label) => ({ type: "expect_outbound", label, frame });
const inbound = (frame) => ({ type: "emit_inbound", frame });
const reply = (id, result) => inbound({ id, result });
const notify = (method, params) => inbound({ method, params });

function expectedFrame(msg, mode) {
  switch (msg.method) {
    case "initialize":
      return { ...msg, params: INITIALIZE };
    case "thread/start": {
      // Real Chorus sessions persist, including the lab scenarios that used ephemeral threads.
      const { ephemeral, ...params } = msg.params;
      if (ephemeral !== undefined && ephemeral !== true)
        throw new Error("Unexpected captured ephemeral value");
      return { ...msg, params: { ...params, ...threadOptions(mode), serviceName: "chorus" } };
    }
    case "thread/resume":
    case "thread/fork":
      return { ...msg, params: { ...msg.params, ...threadOptions(mode), excludeTurns: true } };
    case "turn/start":
      return { ...msg, params: { ...msg.params, ...turnOptions(mode) } };
    case "config/read":
      return { ...msg, params: { ...msg.params, cwd: "<string>" } };
    default:
      return { ...msg };
  }
}

function write(scenario, records, { mode = "plan", synthetic = false, adaptations } = {}) {
  const origins = [
    ...new Set(records.flatMap((entry) => (entry.source === undefined ? [] : [entry.source]))),
  ];
  const metadata = { captures: origins, ...(synthetic ? { synthetic: true } : {}), adaptations };
  const transcript = [
    { type: "transcript_start", provider: "codex", cliVersion: "0.173.0", scenario, metadata },
  ];
  const ids = new Map();
  let nextId = 1;
  for (const entry of records) {
    if (entry.record === undefined) {
      transcript.push(entry);
      continue;
    }
    const { seq, dir, msg } = entry.record;
    const label = `${entry.source}:${seq}`;
    if (dir === "out") {
      const frame = expectedFrame(msg, mode);
      if ("id" in frame && "method" in frame) {
        ids.set(`${entry.source}:${frame.id}`, nextId);
        frame.id = nextId++;
      }
      transcript.push(outbound(frame, label));
    } else if (dir === "in") {
      // Responses to Chorus requests use JsonRpcPeer's sequence. Server request ids are native.
      if ("id" in msg && !("method" in msg)) {
        const id = ids.get(`${entry.source}:${msg.id}`);
        if (id === undefined) throw new Error(`Unmatched captured response ${label}`);
        transcript.push(inbound({ ...msg, id }));
      } else transcript.push(inbound(msg));
    } else if (dir === "stderr") {
      transcript.push({ type: "emit_stderr", text: entry.record.text });
    } else if (dir === "exit" && (entry.record.code !== 0 || entry.record.signal !== null)) {
      // fakeCli exits by code on all platforms, including the Windows test runner.
      const code = entry.record.code ?? (entry.record.signal === "SIGTERM" ? 143 : 1);
      transcript.push({ type: "runtime_exit", code });
    }
  }
  writeFileSync(
    new URL(`${scenario}.ndjson`, output),
    transcript.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
}

// Select the captured exchanges the adapter performs. Setup probes from the lab, history
// reads, repeated interrupts and explicit thread cleanup are outside those exchanges.
const probeFrames = [
  ...include("01", 4, 6),
  ...include("01", 8),
  ...include("01", 14, 18),
  ...include("10", 10, 11),
  ...include("01", 21),
];
// Capture 01 intentionally withheld the config/read payload.
write(
  "01-probe",
  [
    ...probeFrames,
    reply(5, {
      config: {
        mcp_servers: {
          codegraph: { enabled: true, env: { TOKEN: "synthetic-config-value" } },
          "team.dev": { enabled: true, command: "demo-server" },
          "review team": { enabled: true, command: "demo-server" },
        },
      },
    }),
  ],
  { synthetic: true },
);
write(
  "lean-probe-refreshed",
  [
    ...probeFrames,
    reply(5, {
      config: {
        mcp_servers: {
          refreshed: { enabled: true, command: "demo-server" },
          "review team": { enabled: true, url: "https://example.invalid/mcp" },
        },
      },
    }),
  ],
  { synthetic: true },
);
write("lean-no-mcp", [...include("01", 4, 6), ...include("01", 21), reply(2, { config: {} })], {
  synthetic: true,
});
write(
  "lean-project-mcp",
  [
    ...include("01", 4, 6),
    ...include("01", 21),
    reply(2, {
      config: {
        mcp_servers: {
          project_tools: { enabled: true, command: "demo-server" },
          "project.tool": { enabled: true, command: "demo-server" },
        },
      },
    }),
  ],
  { synthetic: true },
);
write(
  "lean-config-failure",
  [...include("01", 4, 6), ...include("01", 21), reply(2, { config: { mcp_servers: [] } })],
  { synthetic: true },
);
write("01-quota", [...include("01", 4, 6), ...include("01", 19, 20)]);
write("02-plain-turn", include("02", 2, 49));
write("03-resume", [
  ...include("03", 2, 4),
  ...include("03", 8, 25),
  ...include("03", 27, 28),
  ...include("03", 30, 44),
]);
write("03-fork", [...include("03", 2, 4), ...include("03", 45, 47), ...include("03", 49, 54)]);
const askCapture = {
  mode: "ask",
  adaptations: [
    "The outgoing thread/start sandbox is read-only for Chorus ask mode. The capture used workspace-write and the same untrusted approval policy.",
  ],
};
write("04-command-approval", include("04", 2, 44), askCapture);
write("05-file-decline", include("05", 2, 48), { mode: "ask" });
write("06-interrupt-streaming", include("06", 2, 32));
write(
  "07-interrupt-approval",
  [
    ...include("07", 2, 35),
    outbound(
      { id: 0, error: { code: -32800, message: "Codex request was cancelled" } },
      "cancelled approval",
    ),
  ],
  askCapture,
);
write("08-missing-rollout", [...include("08", 2, 7), ...include("08", 14, 15)]);
write("09-killed-discovery", include("09", 2, 7));

function syntheticTurn(
  id,
  text,
  mode = "plan",
  turnId = `turn-${id}`,
  model = MODEL,
  effort = "low",
  input = [textInput(text)],
) {
  return [
    outbound(
      {
        id,
        method: "turn/start",
        params: { threadId: THREAD, input, ...turnOptions(mode, model), effort, summary: "none" },
      },
      "turn/start",
    ),
    reply(id, { turn: { id: turnId, status: "inProgress", error: null } }),
    notify("turn/started", {
      threadId: THREAD,
      turn: { id: turnId, status: "inProgress", error: null },
    }),
  ];
}

function textInput(text) {
  return { type: "text", text, text_elements: [] };
}

function terminal(turnId, status = "completed", error = null) {
  return notify("turn/completed", { threadId: THREAD, turn: { id: turnId, status, error } });
}

const START = include("02", 2, 8);
const TURN = syntheticTurn(3, "test");
const END = terminal("turn-3");
const scoped = { threadId: THREAD, turnId: "turn-3" };
const synthetic = { synthetic: true };

write(
  "08-garbage-and-deletion",
  [
    ...START,
    ...TURN,
    inbound("not JSON from Codex"),
    inbound({ unexpected: true }),
    ...include("08", 5, 6),
    ...include("08", 21),
    ...include("08", 23),
    notify("future/unknown", { ...scoped, payload: "private-value" }),
    END,
  ],
  synthetic,
);

write(
  "09-killed-turn",
  [
    ...START,
    ...TURN,
    notify("item/agentMessage/delta", { ...scoped, itemId: "partial", delta: "working" }),
    outbound(
      {
        id: 4,
        method: "turn/steer",
        params: {
          threadId: THREAD,
          expectedTurnId: "turn-3",
          input: [textInput("continue")],
          clientUserMessageId: "<uuid>",
        },
      },
      "steer in flight",
    ),
    {
      type: "emit_stderr",
      text: "fatal transport failure\nAuthorization: Bearer sensitive-stderr\n",
    },
    ...include("09", 7),
  ],
  synthetic,
);

const modes = ["plan", "ask", "edits", "full"];
write(
  "10-mode-presets",
  [
    ...START,
    ...modes.flatMap((mode, i) => {
      const id = 3 + i;
      const turnId = `turn-${id}`;
      const model = i === 3 ? "gpt-6.2-sol" : MODEL;
      const effort = i === 3 ? "high" : "low";
      return [...syntheticTurn(id, mode, mode, turnId, model, effort), terminal(turnId)];
    }),
  ],
  synthetic,
);

write(
  "credential-refresh",
  [
    ...START,
    ...TURN,
    inbound({
      id: 0,
      method: "account/chatgptAuthTokens/refresh",
      params: { reason: "unauthorized", previousAccountId: "private-account-id" },
    }),
    outbound({ id: 0, error: { code: -32601, message: AUTH_ERROR } }, "credential refresh refusal"),
    END,
  ],
  synthetic,
);

write(
  "user-question",
  [
    ...START,
    ...TURN,
    inbound({
      id: 0,
      method: "item/tool/requestUserInput",
      params: {
        ...scoped,
        itemId: "question-1",
        isBlocking: true,
        autoResolutionMs: null,
        questions: [
          {
            id: "color",
            header: "Pick a color",
            question: "Which color?",
            isOther: false,
            isSecret: false,
            options: [{ label: "Blue", description: "Use blue" }],
          },
        ],
      },
    }),
    outbound({ id: 0, result: { answers: { color: { answers: ["Blue"] } } } }, "question answer"),
    notify("serverRequest/resolved", { threadId: THREAD, requestId: 0 }),
    END,
  ],
  synthetic,
);

write(
  "permissions-and-mcp",
  [
    ...START,
    ...TURN,
    inbound({
      id: 0,
      method: "item/permissions/requestApproval",
      params: {
        ...scoped,
        itemId: "permissions",
        reason: "Needs network access",
        permissions: { network: { enabled: true }, fileSystem: null },
      },
    }),
    outbound(
      { id: 0, result: { permissions: { network: { enabled: true } }, scope: "turn" } },
      "permissions answer",
    ),
    inbound({
      id: "elicitation-1",
      method: "mcpServer/elicitation/request",
      params: { ...scoped, serverName: "demo", message: "Proceed?" },
    }),
    outbound(
      {
        id: "elicitation-1",
        error: { code: -32601, message: "Chorus does not handle Codex MCP elicitation requests." },
      },
      "MCP elicitation refusal",
    ),
    END,
  ],
  synthetic,
);

const rateLimits = {
  limitId: "codex",
  primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1796491727 },
  secondary: { usedPercent: 49, windowDurationMins: 10080, resetsAt: 1796901532 },
};
write(
  "pushed-quota",
  [
    ...START,
    ...TURN,
    notify("account/rateLimits/updated", { rateLimits }),
    notify("account/rateLimits/updated", {
      rateLimits: { limitId: "other", primary: { usedPercent: 1 } },
    }),
    notify("account/rateLimits/updated", {
      rateLimits: { limitId: "codex", primary: { usedPercent: 99 } },
    }),
    END,
  ],
  synthetic,
);

write(
  "usage-limit",
  [
    ...START,
    ...TURN,
    terminal("turn-3", "failed", {
      message: "Usage limit reached",
      codexErrorInfo: "usageLimitExceeded",
      additionalDetails: null,
      misalignment: null,
    }),
    outbound(
      { id: 4, method: "account/rateLimits/read", params: null },
      "usage limit reset lookup",
    ),
    reply(4, { rateLimits }),
  ],
  synthetic,
);

const [startImage, imageAccepted, imageStarted] = syntheticTurn(
  3,
  "test",
  "plan",
  "turn-3",
  MODEL,
  "low",
  [textInput("test"), { type: "localImage", path: "<string>" }],
);
write(
  "steer",
  [
    ...START,
    startImage,
    imageStarted,
    imageAccepted,
    notify("item/agentMessage/delta", { ...scoped, itemId: "reply", delta: "working" }),
    outbound(
      {
        id: 4,
        method: "turn/steer",
        params: {
          threadId: THREAD,
          expectedTurnId: "turn-3",
          input: [textInput("continue")],
          clientUserMessageId: "<uuid>",
        },
      },
      "steer active turn",
    ),
    reply(4, { turnId: "turn-3" }),
    END,
  ],
  synthetic,
);

write(
  "close-running-turn",
  [
    ...START,
    ...TURN,
    notify("item/agentMessage/delta", { ...scoped, itemId: "partial", delta: "working" }),
  ],
  synthetic,
);

write(
  "abort-startup",
  [outbound({ id: 1, method: "initialize", params: INITIALIZE }, "aborted initialize")],
  synthetic,
);

const [rejectStart, , rejectedStarted] = syntheticTurn(3, "reject");
write(
  "rejected-start",
  [
    ...START,
    rejectStart,
    rejectedStarted,
    notify("item/agentMessage/delta", {
      ...scoped,
      itemId: "unaccepted",
      delta: "unaccepted text",
    }),
    notify("thread/settings/updated", {
      threadId: THREAD,
      threadSettings: { model: "unaccepted-model", effort: "max" },
    }),
    notify("account/rateLimits/updated", { rateLimits }),
    inbound({
      id: 0,
      method: "item/commandExecution/requestApproval",
      params: { ...scoped, itemId: "unaccepted-command", command: "unaccepted command" },
    }),
    inbound({ id: 3, error: { code: -32600, message: "Invalid model" } }),
    outbound(
      { id: 0, error: { code: -32800, message: "Codex request has no active turn" } },
      "cancel unaccepted request",
    ),
    ...syntheticTurn(4, "retry"),
    terminal("turn-4"),
  ],
  synthetic,
);

const [timedStart, , timedStarted] = syntheticTurn(3, "test");
write(
  "start-timeout",
  [
    ...START,
    timedStart,
    timedStarted,
    {
      type: "emit_stderr",
      text: "waiting for turn start\nAuthorization: Bearer synthetic-stderr-value\n",
    },
  ],
  synthetic,
);
write(
  "steer-timeout",
  [
    ...START,
    ...TURN,
    outbound(
      {
        id: 4,
        method: "turn/steer",
        params: {
          threadId: THREAD,
          expectedTurnId: "turn-3",
          input: [textInput("continue")],
          clientUserMessageId: "<uuid>",
        },
      },
      "unanswered steer",
    ),
    { type: "emit_stderr", text: "waiting for steer\n" },
  ],
  synthetic,
);

for (const [name, interruptResponse] of [
  [
    "interrupt-no-active",
    inbound({ id: 4, error: { code: -32600, message: "no active turn to interrupt" } }),
  ],
  ["interrupt-missed-completion", reply(4, {})],
]) {
  write(
    name,
    [
      ...START,
      ...TURN,
      notify("item/agentMessage/delta", { ...scoped, itemId: "partial", delta: "in progress" }),
      outbound(
        { id: 4, method: "turn/interrupt", params: { threadId: THREAD, turnId: "turn-3" } },
        "interrupt",
      ),
      interruptResponse,
      notify("turn/completed", { threadId: THREAD, turn: { id: 3 } }),
      ...syntheticTurn(5, "retry"),
      terminal("turn-3", "interrupted"),
      terminal("turn-5"),
    ],
    synthetic,
  );
}

write(
  "interrupt-finalizing",
  [
    ...START,
    ...TURN,
    outbound(
      { id: 4, method: "turn/interrupt", params: { threadId: THREAD, turnId: "turn-3" } },
      "interrupt",
    ),
    terminal("turn-3", "failed", {
      message: "Usage limit reached",
      codexErrorInfo: "usageLimitExceeded",
    }),
    outbound({ id: 5, method: "account/rateLimits/read", params: null }, "resolve usage reset"),
    inbound({ id: 4, error: { code: -32600, message: "no active turn to interrupt" } }),
    reply(5, { rateLimits }),
  ],
  synthetic,
);

write(
  "effective-settings",
  [
    ...START,
    ...syntheticTurn(3, "test", "plan", "turn-3", "gpt-6.2-sol", "high"),
    notify("thread/settings/updated", {
      threadId: THREAD,
      threadSettings: { model: "gpt-6.1-sol", effort: "low" },
    }),
    END,
  ],
  synthetic,
);
