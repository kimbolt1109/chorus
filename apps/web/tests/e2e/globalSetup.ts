import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function readyPort(line: string): number | null {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) return null;
    const message = value as Record<string, unknown>;
    return message.type === "chorus.ready" &&
      typeof message.port === "number" &&
      Number.isInteger(message.port) &&
      message.port > 0
      ? message.port
      : null;
  } catch {
    return null;
  }
}

/** Waits for the `chorus.ready` line the server prints under `APP_SHELL_STDIO=1`, as the desktop shell does. */
function waitForReady(child: ChildProcessWithoutNullStreams): Promise<number> {
  return new Promise((resolveReady, rejectReady) => {
    const onExit = (code: number | null) => {
      clearTimeout(timeout);
      rejectReady(new Error(`Chorus server exited before ready (code ${String(code)})`));
    };
    const timeout = setTimeout(() => {
      child.off("exit", onExit);
      rejectReady(new Error("Timed out waiting for the Chorus server's chorus.ready line"));
    }, 30_000);
    child.once("exit", onExit);
    let buffer = "";
    child.stdout.setEncoding("utf8");
    // Keeps reading after ready so the server's later shell messages never fill the pipe.
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const port = readyPort(line.trim());
        if (port === null) continue;
        clearTimeout(timeout);
        child.off("exit", onExit);
        resolveReady(port);
      }
    });
    child.stderr.resume();
    child.once("error", (error) => {
      clearTimeout(timeout);
      child.off("exit", onExit);
      rejectReady(error);
    });
  });
}

async function shutdown(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  await new Promise<void>((resolveShutdown) => {
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      resolveShutdown();
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolveShutdown();
    });
    if (child.stdin.writable) child.stdin.write('{"type":"chorus.shutdown"}\n');
  });
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const token = randomBytes(32).toString("base64url");
  const tempRoot = await mkdtemp(join(tmpdir(), "chorus-playwright-"));
  const dataDir = join(tempRoot, "data");
  const repoRoot = join(tempRoot, "repos");
  const homeDir = join(tempRoot, "home");
  await mkdir(repoRoot, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  const serverPath = join(root, "apps", "server", "dist", "index.js");

  let child: ChildProcessWithoutNullStreams | undefined;
  try {
    const server = spawn(process.execPath, [serverPath], {
      cwd: root,
      env: {
        ...process.env,
        APP_DATA_DIR: dataDir,
        APP_HOME_DIR: homeDir,
        APP_HOST: "127.0.0.1",
        APP_PORT: "0",
        APP_WEB_DIR: join(root, "apps", "web", "dist"),
        APP_SESSION_TOKEN: token,
        APP_LOG_LEVEL: "error",
        APP_SHELL_STDIO: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child = server;
    const port = await waitForReady(server);
    process.env.CHORUS_E2E_ORIGIN = `http://127.0.0.1:${port}`;
    process.env.CHORUS_E2E_REPOS = repoRoot;
    process.env.CHORUS_E2E_TOKEN = token;
    return async () => {
      await shutdown(server);
      await rm(tempRoot, { recursive: true, force: true, maxRetries: 5 });
    };
  } catch (error) {
    if (child !== undefined) await shutdown(child);
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5 });
    throw error;
  }
}
