import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { renderDotSpriteBraille } from "@chorus/core";

import { runCli } from "@/cli.js";
import { loadConfig } from "@/config.js";

/** Formats Uriel's 2-line Braille header banner for standalone greetings and diagnostics. */
export function formatUrielBanner(): string {
  const [top, bottom] = renderDotSpriteBraille("uriel");
  return `${top}  URIEL\n${bottom}  Archangel Multi-Agent Orchestrator`;
}

function canonicalPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return resolve(filePath);
  }
}

function isMainEntrypoint(argv1: string | undefined, metaUrl: string): boolean {
  if (argv1 === undefined) return false;
  const entryPath = canonicalPath(argv1);
  const selfPath = canonicalPath(fileURLToPath(metaUrl));
  return process.platform === "win32"
    ? entryPath.toLowerCase() === selfPath.toLowerCase()
    : entryPath === selfPath;
}

if (isMainEntrypoint(process.argv[1], import.meta.url)) {
  const config = loadConfig();
  void runCli(process.argv.slice(2), config).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Fatal error: ${msg}\n`);
      process.exitCode = 1;
    },
  );
}
