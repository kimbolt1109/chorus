import { execFile } from "node:child_process";

import type { LocalServerCandidate, LocalServerScannerPort } from "@/domain/preview/previewPort.js";

const SCAN_TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_CANDIDATES = 20;
/** Privileged ports belong to system services, never to a dev server Chorus should preview. */
const MIN_PORT = 1024;
const TCP_ROW = /^(?:\[([0-9a-fA-F:]+)\]|([^:[\]]+)):(\d+)$/;

type Environment = Record<string, string | undefined>;

export interface LocalServerScannerDeps {
  env: Environment;
  /** Chorus's own port, which is never offered as a preview target. */
  ownPort: () => number | null;
  platform?: NodeJS.Platform;
}

/**
 * Listening loopback TCP ports worth previewing. Windows is scanned through `netstat -ano -p TCP`
 * with `shell: false`; a failed scan, or a platform without a scanner, answers `[]` rather than
 * failing the RPC.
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
  const output = await runNetstat(deps.env);
  if (output === null) return [];

  const ownPort = deps.ownPort();
  const ports = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    const port = listeningLoopbackPort(line);
    if (port === null) continue;
    if (port < MIN_PORT || port === ownPort) continue;
    ports.add(port);
    if (ports.size >= MAX_CANDIDATES) break;
  }

  return [...ports]
    .sort((left, right) => left - right)
    .map((port) => ({
      port,
      url: `http://127.0.0.1:${port}`,
      label: `Port ${port}`,
    }));
}

function runNetstat(env: Environment): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "netstat",
      ["-ano", "-p", "TCP"],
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
function listeningLoopbackPort(line: string): number | null {
  const columns = line.trim().split(/\s+/);
  if (columns.length < 4) return null;
  if ((columns[0] ?? "").toUpperCase() !== "TCP") return null;

  const foreign = columns[2] ?? "";
  if (!foreign.endsWith(":0") && !foreign.endsWith(":*")) return null;

  const local = TCP_ROW.exec(columns[1] ?? "");
  if (local === null) return null;
  const isLoopback = local[1] !== undefined ? local[1] === "::1" : local[2] === "127.0.0.1";
  if (!isLoopback) return null;

  const port = Number(local[3]);
  return Number.isInteger(port) && port > 0 ? port : null;
}
