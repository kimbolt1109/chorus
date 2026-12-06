import type { ChildProcess, spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";

const LOOPBACK_HOST = "127.0.0.1";
const HEALTH_REQUEST_TIMEOUT_MS = 1_000;

export function attachLineReader(
  stream: NodeJS.ReadableStream | null,
  onLine: (line: string) => void,
): void {
  if (stream === null) return;
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      onLine(line);
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) {
      onLine(buffer);
      buffer = "";
    }
  });
}

export async function checkServerHealth(port: number, fetchFn: typeof fetch): Promise<boolean> {
  try {
    const response = await fetchFn(`http://${LOOPBACK_HOST}:${port}/api/health`, {
      signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const payload: unknown = await response.json();
    return (
      typeof payload === "object" &&
      payload !== null &&
      (payload as Record<string, unknown>).ok === true
    );
  } catch {
    return false;
  }
}

export async function terminateChildProcess(
  proc: ChildProcess,
  platform: NodeJS.Platform,
  graceMs: number,
  killProcessTree: (pid: number) => Promise<void>,
): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;

  try {
    if (proc.connected) proc.disconnect();
  } catch {
    // Ignore already disconnected IPC channels.
  }
  try {
    proc.kill("SIGTERM");
  } catch {
    // Process may already have exited.
  }

  if (await waitForProcessExit(proc, graceMs)) return;

  if (platform === "win32" && proc.pid !== undefined) {
    try {
      await killProcessTree(proc.pid);
    } catch {
      // Fall through to SIGKILL fallback below.
    }
  }

  if (proc.exitCode === null && proc.signalCode === null) {
    try {
      proc.kill("SIGKILL");
    } catch {
      // Process already exited.
    }
    await waitForProcessExit(proc, 1_500);
  }
}

export function runWindowsTaskkill(pid: number, spawnProcess: typeof spawn): Promise<void> {
  return new Promise((resolveKill) => {
    const killer = spawnProcess("taskkill", ["/T", "/F", "/PID", String(pid)], {
      stdio: "ignore",
      shell: false,
      windowsHide: true,
    });
    killer.once("error", () => resolveKill());
    killer.once("exit", () => resolveKill());
  });
}

export function reserveLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.unref();
    probe.once("error", reject);
    probe.listen(0, LOOPBACK_HOST, () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close((closeError) => {
        if (closeError !== undefined && closeError !== null) reject(closeError);
        else if (port > 0) resolvePort(port);
        else reject(new Error("Failed to reserve an ephemeral loopback port"));
      });
    });
  });
}

export function delayMs(ms: number): Promise<void> {
  return new Promise((resolveTimer) => {
    const timer = setTimeout(resolveTimer, ms);
    timer.unref?.();
  });
}

function waitForProcessExit(proc: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolveExit) => {
    const onExit = (): void => {
      clearTimeout(timer);
      resolveExit(true);
    };
    const timer = setTimeout(() => {
      proc.off("exit", onExit);
      resolveExit(false);
    }, timeoutMs);
    timer.unref?.();
    proc.once("exit", onExit);
  });
}
