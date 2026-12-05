import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { URL } from "node:url";

const captures = new URL("../../../../docs/research/fixtures/claude/", import.meta.url);
const fixtures = new URL("../../tests/fixtures/claude/", import.meta.url);

function lines(name) {
  return readFileSync(new URL(name, captures), "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function load(name) {
  const stdout = lines(name + ".ndjson");
  const stdin = lines(name + ".stdin.ndjson");
  const meta = JSON.parse(readFileSync(new URL(name + ".meta.json", captures), "utf8"));
  return {
    meta,
    timeline: meta.order.map(([direction, index]) => {
      const frame = (direction === "in" ? stdin : stdout)[index];
      if (frame === undefined) throw new Error("Invalid frame index in " + name);
      return { direction, frame };
    }),
  };
}

function transcript(timeline) {
  return timeline.map(({ direction, frame }) => ({
    type: direction === "in" ? "expect_outbound" : "emit_inbound",
    // Responses echo the captured ID so tests inject it through AdapterDeps.newId.
    frame:
      direction === "in" && frame.type === "control_request"
        ? { ...frame, request_id: "<string>" }
        : frame,
  }));
}

function write(name, capture, timeline, metadata = {}, exit = null) {
  const records = [
    {
      type: "transcript_start",
      provider: "claude",
      cliVersion: "2.1.337",
      scenario: name,
      metadata: { capture, ...metadata },
    },
    ...transcript(timeline),
  ];
  if (exit?.stderr) records.push({ type: "emit_stderr", text: exit.stderr });
  if (typeof exit?.exit?.code === "number" && exit.exit.code !== 0) {
    records.push({ type: "runtime_exit", code: exit.exit.code });
  }
  writeFileSync(
    new URL(name + ".ndjson", fixtures),
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
}

mkdirSync(fixtures, { recursive: true });
const control = load("control-probe").timeline;
const initialize = control.slice(0, 2);
write("probe-initialize", "control-probe", initialize);
write("read-quota", "control-probe", control.slice(0, 4));

const switchIds = new Set([
  "probe-initialize",
  "probe-set_permission_mode:acceptEdits",
  "probe-set_model:sonnet",
  "probe-apply_flag_settings",
]);
let include = false;
const switches = control.filter(({ direction, frame }) => {
  if (direction === "in") include = switchIds.has(frame.request_id);
  return include;
});
write("switch-model-mode", "control-probe", switches);

const approval = load("permission-approval").timeline;
const secondTurn = approval.findIndex(
  ({ direction, frame }, index) => index > 2 && direction === "in" && frame.type === "user",
);
if (secondTurn === -1) throw new Error("The approval capture is missing its second turn");
write("approval-allowed", "permission-approval", approval.slice(0, secondTurn), {
  capturedTurn: 0,
});
write(
  "approval-denied",
  "permission-approval",
  [...approval.slice(0, 2), ...approval.slice(secondTurn)],
  { capturedTurn: 1 },
);

for (const name of [
  "plain-question",
  "interrupt-mid-stream",
  "interrupt-mid-tool",
  "resume-session-no-prompt-tool",
  "fork-session-effort-no-replay",
  "subagent-agent-tool",
  "error-bad-model",
  "error-not-logged-in",
  "error-resume-unknown-session",
]) {
  const { timeline, meta } = load(name);
  write(name, name, [...initialize, ...timeline], { initializeCapture: "control-probe" }, meta);
}
