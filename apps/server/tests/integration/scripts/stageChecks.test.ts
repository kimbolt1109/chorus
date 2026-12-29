import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it, vi } from "vitest";

const SCRIPT = new URL("../../../../../scripts/stage-checks.mjs", import.meta.url);

const { checkStagedApp } = (await import(/* @vite-ignore */ fileURLToPath(SCRIPT))) as {
  checkStagedApp: (staged: {
    stageDir: string;
    node: string;
    callerEnv: NodeJS.ProcessEnv;
    say: (line: string) => void;
  }) => Promise<void>;
};

/** Code that writes down the environment it was started with. */
const keepEnvironment = (file: string) =>
  `require("node:fs").writeFileSync(${JSON.stringify(file)}, JSON.stringify(process.env));`;

/** Stands in for node-pty: "opens" a terminal that prints what the check looks for. */
const TERMINAL = `
exports.spawn = () => ({
  onData: (listener) => listener("chorus-pty-ok"),
  onExit: (listener) => listener(),
});
`;

/** Stands in for the server: says that it is ready, serves both pages and keeps "compiled code". */
const SERVER = `
const { writeFileSync, mkdirSync } = require("node:fs");
const server = require("node:http").createServer((request, response) => {
  response.end(request.url === "/api/health" ? '{"ok":true}' : "<html></html>");
});
server.listen(0, "127.0.0.1", () => {
  mkdirSync(process.env.NODE_COMPILE_CACHE, { recursive: true });
  writeFileSync(process.env.NODE_COMPILE_CACHE + "/code", "");
  console.log(JSON.stringify({ type: "chorus.ready", port: server.address().port }));
});
process.stdin.once("data", () => process.exit(0));
`;

let stageDir = "";

/** A staged app of stand-ins, and the environment each of them was started with. */
function stagedApp() {
  stageDir = mkdtempSync(join(tmpdir(), "chorus-stage-"));
  const files = {
    terminal: join(stageDir, "terminal.json"),
    server: join(stageDir, "server.json"),
  };
  const pty = join(stageDir, "node_modules", "node-pty");
  mkdirSync(pty, { recursive: true });
  mkdirSync(join(stageDir, "server"));
  writeFileSync(join(pty, "index.js"), keepEnvironment(files.terminal) + TERMINAL);
  writeFileSync(join(stageDir, "server", "index.js"), keepEnvironment(files.server) + SERVER);
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  return () => [read(files.terminal), read(files.server)];
}

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(stageDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it.runIf(process.platform === "win32")(
  "starts neither the terminal nor the server with anything of the person who builds it",
  async () => {
    vi.stubEnv("SOME_API_KEY", "the-packagers-key");
    vi.stubEnv("CODEX_HOME", "C:\\Users\\the-packager\\codex");
    vi.stubEnv("HOMEDRIVE", "C:");
    vi.stubEnv("HOMEPATH", "\\Users\\the-packager");
    const started = stagedApp();

    await checkStagedApp({
      stageDir,
      node: process.execPath,
      callerEnv: process.env,
      say: () => undefined,
    });

    for (const env of started()) {
      expect(JSON.stringify(env)).not.toMatch(/the-packager/);
      expect(env.USERPROFILE).toContain("uriel-stage-home-");
      expect(env.USERPROFILE).not.toBe(process.env.USERPROFILE);
      expect(existsSync(env.USERPROFILE!)).toBe(false);
    }
  },
);
