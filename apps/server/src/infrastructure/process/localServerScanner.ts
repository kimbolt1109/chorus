import { execFile } from "node:child_process";

import type { LocalServerCandidate, LocalServerScannerPort } from "@/domain/preview/previewPort.js";

import { windowsProgram } from "./windowsPrograms.js";

const SCAN_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_CANDIDATES = 20;
/** Privileged ports belong to system services, never to a dev server Chorus should preview. */
const MIN_PORT = 1024;
const TCP_ROW = /^(?:\[([0-9a-fA-F:]+)\]|([^:[\]]+)):(\d+)$/;

type Environment = Record<string, string | undefined>;

export interface LocalServerScannerDeps {
  env: Environment;
  /** Chorus's own port(s), which are never offered as preview targets. */
  ownPort?: () => number | null;
  ownPorts?: () => ReadonlySet<number>;
  platform?: NodeJS.Platform;
}

/**
 * Listening loopback TCP ports worth previewing. Windows is scanned through `netstat -ano -p TCP`
 * and `-p TCPv6` with `shell: false`; a failed scan, or a platform without a scanner, answers `[]`
 * rather than failing the RPC.
 */
export function createLocalServerScanner(deps: LocalServerScannerDeps): LocalServerScannerPort {
  return {
    async scan(): Promise<LocalServerCandidate[]> {
      return scanLocalServers(deps);
    },
  };
}

async function scanLocalServers(deps: LocalServerScannerDeps): Promise<LocalServerCandidate[]> {
  if ((deps.platform ?? process.platform) !== "win32") return [];
  const [v4Output, v6Output] = await Promise.all([
    runNetstat(deps.env, "TCP"),
    runNetstat(deps.env, "TCPv6"),
  ]);
  if (v4Output === null && v6Output === null) return [];

  const ownPorts = resolveOwnPorts(deps);
  const byPort = new Map<number, "v4" | "v6">();
  for (const output of [v4Output, v6Output]) {
    if (output === null) continue;
    for (const line of output.split(/\r?\n/)) {
      const hit = listeningLoopbackPort(line);
      if (hit === null) continue;
      if (hit.port < MIN_PORT || ownPorts.has(hit.port)) continue;
      // Prefer IPv4 URL when a server binds dual-stack on both 127.0.0.1 and [::1].
      if (!byPort.has(hit.port) || hit.family === "v4") {
        byPort.set(hit.port, hit.family);
      }
    }
  }

  return [...byPort.entries()]
    .sort((left, right) => left[0] - right[0])
    .slice(0, MAX_CANDIDATES)
    .map(([port, family]) => ({
      port,
      url: family === "v6" ? `http://[::1]:${port}` : `http://127.0.0.1:${port}`,
      label: `Port ${port}`,
    }));
}

function resolveOwnPorts(deps: LocalServerScannerDeps): ReadonlySet<number> {
  if (deps.ownPorts !== undefined) return deps.ownPorts();
  const single = deps.ownPort?.() ?? null;
  return single === null ? new Set() : new Set([single]);
}

function runNetstat(env: Environment, protocol: "TCP" | "TCPv6"): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      windowsProgram("netstat"),
      ["-ano", "-p", protocol],
      {
        env,
        encoding: "utf8",
        windowsHide: true,
        shell: false,
        timeout: SCAN_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
      },
      (error, stdout) => {
        resolve(error === null ? stdout : null);
      },
    );
  });
}

/**
 * A listening socket has no peer, so netstat prints a zero foreign port in every locale; matching
 * the address shape instead of the translated state word keeps this working on any Windows language.
 */
function listeningLoopbackPort(line: string): { port: number; family: "v4" | "v6" } | null {
  const columns = line.trim().split(/\s+/);
  if (columns.length < 4) return null;
  if ((columns[0] ?? "").toUpperCase() !== "TCP") return null;

  const foreign = columns[2] ?? "";
  if (!foreign.endsWith(":0") && !foreign.endsWith(":*")) return null;

  const local = TCP_ROW.exec(columns[1] ?? "");
  if (local === null) return null;
  let family: "v4" | "v6";
  if (local[1] !== undefined) {
    if (local[1] !== "::1") return null;
    family = "v6";
  } else if (local[2] === "127.0.0.1") {
    family = "v4";
  } else {
    return null;
  }

  const port = Number(local[3]);
  return Number.isInteger(port) && port > 0 ? { port, family } : null;
}
