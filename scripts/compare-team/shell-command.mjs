import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";

import { StoppedError } from "./errors.mjs";

const TAIL_CHARS = 4000;
/** A program left running by the command may hold its output open; it is not waited for. */
const OUTPUT_GRACE_MS = 500;

/**
 * Runs a check as the shell would. Never rejects for a failing command: `passed` says how it went.
 *
 * @param {string} command
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, minutes: number, signal?: AbortSignal }} options
 * @returns {Promise<{ passed: boolean, timedOut: boolean, tail: string }>}
 */
export function runShellCommand(command, { cwd, env, minutes, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new StoppedError());
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "";
    let timedOut = false;
    const keep = (chunk) => (tail = (tail + chunk).slice(-TAIL_CHARS));
    child.stdout.setEncoding("utf8").on("data", keep);
    child.stderr.setEncoding("utf8").on("data", keep);
    const stop = () => stopTree(child.pid);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, minutes * 60_000);
    signal?.addEventListener("abort", stop, { once: true });
    const settle = (passed) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(new StoppedError());
      resolve({ passed: passed && !timedOut, timedOut, tail: tail.trim() });
    };
    child.once("error", (error) => {
      keep(String(error.message));
      settle(false);
    });
    child.once("exit", (code) => {
      const grace = setTimeout(() => settle(code === 0), OUTPUT_GRACE_MS);
      child.once("close", () => {
        clearTimeout(grace);
        settle(code === 0);
      });
    });
  });
}

function stopTree(pid) {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    spawnSync(taskkill, ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // It has already ended.
  }
}
