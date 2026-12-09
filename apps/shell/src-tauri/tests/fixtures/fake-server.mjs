// A stand-in for apps/server that speaks only the shell stdio protocol, for the Rust tests.
// FAKE_MODE: ok (default) | no-ready | exit-early | crash-after-ready | ignore-shutdown
// FAKE_LOG_FILE: where it writes what it saw (stdin lines, a few env values, child pids).
// FAKE_GRANDCHILD=1: starts a child process that outlives a polite shutdown.
// FAKE_NOTIFY_DELAY_MS: how long after "ready" it sends its one notification (default: at once).
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import process from "node:process";
import { setTimeout } from "node:timers";

const mode = process.env.FAKE_MODE ?? "ok";
const logFile = process.env.FAKE_LOG_FILE;
const note = (text) => {
  if (logFile) appendFileSync(logFile, `${text}\n`);
};
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

if (mode === "exit-early") {
  process.stderr.write("fake server cannot start\n");
  process.exit(3);
}

const server = createServer((request, response) => {
  if (request.url === "/api/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, protocol: 1 }));
    return;
  }
  // A body that names the path, so the window shows where it was sent (a notification click goes to
  // /t/abc) instead of Chromium's error page for an empty 404.
  const path = String(request.url).replace(/[^\w/.?=&%-]/g, "");
  response.writeHead(404, { "content-type": "text/html" });
  response.end(`<!doctype html><title>fake server</title><p>fake server page: ${path}</p>`);
});

const shutdown = () => {
  note("shutdown");
  server.close();
  process.exit(0);
};

let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  pending += chunk;
  const lines = pending.split("\n");
  pending = lines.pop() ?? "";
  for (const line of lines) {
    note(`stdin ${line}`);
    try {
      if (JSON.parse(line).type === "chorus.shutdown" && mode !== "ignore-shutdown") shutdown();
    } catch {
      // not JSON: ignored, like the real server
    }
  }
});
process.stdin.on("end", () => {
  note("stdin-closed");
  if (mode !== "ignore-shutdown") shutdown();
});

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  note(
    `env shell_stdio=${process.env.APP_SHELL_STDIO} host=${process.env.APP_HOST} ` +
      `data=${process.env.APP_DATA_DIR} web=${process.env.APP_WEB_DIR} ` +
      `level=${process.env.APP_LOG_LEVEL} port_arg=${process.env.APP_PORT} ` +
      `token_length=${(process.env.APP_SESSION_TOKEN ?? "").length} ` +
      `electron=${process.env.ELECTRON_RUN_AS_NODE === undefined ? "unset" : "set"}`,
  );
  if (process.env.FAKE_GRANDCHILD === "1") {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    note(`grandchild ${child.pid}`);
  }
  if (mode === "no-ready") return;
  send({ type: "chorus.ready", port });
  process.stdout.write("a log line that is not JSON\n");
  const notify = () =>
    send({
      type: "chorus.notify",
      id: "n1",
      title: "Uriel - Approval needed",
      body: "Run npm test?",
      route: "/t/abc",
    });
  // FAKE_NOTIFY_DELAY_MS: send the notification later, once the window is up (manual checks).
  const delay = Number(process.env.FAKE_NOTIFY_DELAY_MS ?? 0);
  if (delay > 0) setTimeout(notify, delay);
  else notify();
  send({ type: "chorus.busy", working: 2 });
  if (mode === "crash-after-ready") {
    setTimeout(() => {
      process.stderr.write("fake server crashed\n");
      process.exit(7);
    }, 300);
  }
});
