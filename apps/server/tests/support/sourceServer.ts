import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { RpcSocket } from "./rpcSocket.js";

const SERVER_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export interface SourceServer {
  readonly pid: number;
  readonly token: string;
  /** Resolves with the port, or with null when the server ended before it was ready. */
  readonly ready: Promise<number | null>;
  readonly exit: Promise<number | null>;
  /** What it has said so far to a shell and as errors. */
  readonly stdout: () => string;
  readonly stderr: () => string;
  /** Asks for an orderly end, as the desktop shell does. */
  shutDown(): Promise<number | null>;
  /** Ends the process without a word, as a crash does. */
  kill(): Promise<void>;
  /** A client that holds the session token. */
  connect(): Promise<RpcSocket>;
}

/**
 * Real servers, each a process of its own started from the source, that share one data folder. They
 * see an empty home folder and no agent CLI.
 */
export class ServersOnOneFolder {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "uriel-one-folder-")));
  readonly dataDir = join(this.root, "data");
  private readonly servers: SourceServer[] = [];

  start(): SourceServer {
    const home = join(this.root, "home");
    mkdirSync(home, { recursive: true });
    const token = randomBytes(32).toString("base64url");
    const system = process.env.SystemRoot ?? "C:\\Windows";
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: SERVER_ROOT,
      env: {
        SystemRoot: system,
        ComSpec: join(system, "System32", "cmd.exe"),
        PATH: home,
        HOME: home,
        USERPROFILE: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        TEMP: home,
        TMP: home,
        APP_HOME_DIR: home,
        APP_DATA_DIR: this.dataDir,
        APP_SHELL_STDIO: "1",
        APP_HOST: "127.0.0.1",
        APP_PORT: "0",
        APP_LOG_LEVEL: "warn",
        APP_SESSION_TOKEN: token,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdin.on("error", () => undefined);
    let stdout = "";
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const exit = once(child, "close").then(([code]) => code as number | null);
    const ready = new Promise<number | null>((resolveReady) => {
      createInterface({ input: child.stdout }).on("line", (line) => {
        stdout += `${line}\n`;
        const port = /^\{"type":"chorus\.ready","port":(\d+)\}$/.exec(line)?.[1];
        if (port !== undefined) resolveReady(Number(port));
      });
      void exit.then(() => resolveReady(null));
    });
    const server: SourceServer = {
      pid: child.pid ?? 0,
      token,
      ready,
      exit,
      stdout: () => stdout,
      stderr: () => stderr,
      shutDown: () => {
        child.stdin.end('{"type":"chorus.shutdown"}\n');
        return exit;
      },
      kill: async () => {
        child.kill("SIGKILL");
        await exit;
      },
      connect: async () => {
        const port = await ready;
        if (port === null) throw new Error(`the server did not start: ${stderr}`);
        const client = new RpcSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
        await client.ready();
        return client;
      },
    };
    this.servers.push(server);
    return server;
  }

  read(name: string): string | null {
    const file = join(this.dataDir, name);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  }

  async remove(): Promise<void> {
    await Promise.all(this.servers.map((server) => server.kill()));
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
