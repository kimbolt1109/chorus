import { fork, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface ReadyMessage {
  type: "chorus.ready";
  port: number;
}

function isReadyMessage(value: unknown): value is ReadyMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "chorus.ready" &&
    "port" in value &&
    typeof value.port === "number"
  );
}

function waitForReady(child: ChildProcess): Promise<number> {
  return new Promise((resolveReady, rejectReady) => {
    const onExit = (code: number | null) => {
      clearTimeout(timeout);
      rejectReady(new Error(`Chorus server exited before ready (code ${String(code)})`));
    };
    const timeout = setTimeout(() => {
      child.off("exit", onExit);
      rejectReady(new Error("Timed out waiting for Chorus server ready IPC message"));
    }, 30_000);
    child.once("exit", onExit);
    child.on("message", (message: unknown) => {
      if (!isReadyMessage(message)) return;
      clearTimeout(timeout);
      child.off("exit", onExit);
      resolveReady(message.port);
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      child.off("exit", onExit);
      rejectReady(error);
    });
  });
}

async function shutdown(child: ChildProcess): Promise<void> {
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
    if (child.connected) child.send({ type: "chorus.shutdown" }, () => undefined);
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

  let child: ChildProcess | undefined;
  try {
    const server = fork(serverPath, [], {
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
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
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
