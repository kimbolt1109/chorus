// Stands in for the Uriel server: it speaks the shell protocol and has one agent with a helper of
// its own. Neither ends by itself, and the helper survives when only the server is killed, as the
// commands and MCP servers of a real agent CLI do. FAKE_SERVER_MODE=stubborn ignores every request
// to stop.
import { execFile, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";
import { setInterval, setTimeout } from "node:timers";

const isWindows = process.platform === "win32";
const helperCode = "setInterval(() => {}, 1000)";
const agentCode = `
  const helper = require("node:child_process").spawn(
    process.execPath, ["-e", ${JSON.stringify(helperCode)}],
    { detached: ${isWindows}, stdio: "ignore", windowsHide: true },
  );
  process.stdout.write(String(helper.pid));
  setInterval(() => {}, 1000);
`;
const agent = spawn(process.execPath, ["-e", agentCode], {
  stdio: ["pipe", "pipe", "ignore"],
  detached: !isWindows,
  windowsHide: true,
});
agent.stdout.once("data", (helperPid) => {
  const report = {
    pids: [process.pid, agent.pid, Number(String(helperPid))],
    cwd: process.cwd(),
  };
  writeFileSync(process.env.FAKE_SERVER_REPORT, JSON.stringify(report));
  process.stdout.write(`${JSON.stringify({ type: "chorus.ready", port: 5555 })}\n`);
});

function shutDown() {
  if (process.env.FAKE_SERVER_MODE === "stubborn") return;
  // As the real server does, take a moment to end the agents first.
  setTimeout(() => {
    agent.once("exit", () => process.exit(0));
    if (isWindows) execFile("taskkill", ["/pid", String(agent.pid), "/T", "/F"], () => undefined);
    else process.kill(-agent.pid, "SIGKILL");
  }, 300);
}

createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (JSON.parse(line).type === "chorus.shutdown") shutDown();
  })
  .on("close", shutDown);
setInterval(() => {}, 1000);
