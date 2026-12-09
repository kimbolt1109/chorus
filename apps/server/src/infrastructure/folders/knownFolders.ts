import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import type { KnownFolders } from "@/domain/folders/folderPorts.js";

const SHELL_FOLDERS_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders";
const DOWNLOADS_VALUE = "{374DE290-123F-4565-9164-39C4925E467B}";
/** Nothing waits for the registry, so a busy PC may take its time. */
const REGISTRY_TIMEOUT_MS = 20_000;
/**
 * `reg.exe` writes the console's code page, not UTF-8, so a Korean "바탕 화면" arrives as CP949
 * bytes. Each decoding is tried in turn and the one whose folder exists on disk wins.
 */
const DECODINGS = ["utf-8", "euc-kr", "shift_jis", "gbk", "big5", "windows-1252"] as const;

export interface KnownFolderSources {
  home: string;
  env: NodeJS.ProcessEnv;
  /** The raw output of `reg query` for the user shell folders, or null when it cannot run. */
  readRegistry(): Promise<Buffer | null>;
}

/** Where Desktop, Documents and Downloads really are, which OneDrive often moves and renames. */
export async function resolveKnownFolders(sources: KnownFolderSources): Promise<KnownFolders> {
  const { home, env } = sources;
  const raw = await sources.readRegistry();
  const registered = raw === null ? new Map<string, Buffer>() : parseShellFolderValues(raw);

  const pick = async (name: string, fallback: string): Promise<string | null> => {
    const bytes = registered.get(name);
    if (bytes !== undefined) {
      const found = await firstExistingFolder(decodeAll(bytes).map((text) => expand(text, env)));
      if (found !== null) return found;
    }
    return firstExistingFolder([join(home, fallback)]);
  };

  const [desktop, documents, downloads, oneDrive] = await Promise.all([
    pick("Desktop", "Desktop"),
    pick("Personal", "Documents"),
    pick(DOWNLOADS_VALUE, "Downloads"),
    findOneDrive(home, env),
  ]);
  return { desktop, documents, downloads, oneDrive };
}

/** `Desktop    REG_EXPAND_SZ    %USERPROFILE%\Desktop` lines, keyed by value name, as raw bytes. */
export function parseShellFolderValues(output: Buffer): Map<string, Buffer> {
  const values = new Map<string, Buffer>();
  // latin1 keeps every byte as one character, so the value can be turned back into bytes.
  const text = output.toString("latin1");
  const line = /^[ \t]+(\S+)[ \t]+REG_(?:EXPAND_)?SZ[ \t]+(.+?)[ \t]*$/gm;
  for (const match of text.matchAll(line)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) values.set(name, Buffer.from(value, "latin1"));
  }
  return values;
}

/** Every way the bytes decode cleanly, most likely first. */
export function decodeAll(bytes: Buffer): string[] {
  const texts: string[] = [];
  for (const label of DECODINGS) {
    try {
      const text = new TextDecoder(label, { fatal: true }).decode(bytes);
      if (!texts.includes(text)) texts.push(text);
    } catch {
      // This decoding does not fit; try the next.
    }
  }
  return texts;
}

/** `%USERPROFILE%\Desktop` with the variable filled in; Windows variable names ignore case. */
export function expand(text: string, env: NodeJS.ProcessEnv): string {
  return text.replace(/%([^%]+)%/g, (whole, name: string) => {
    const wanted = name.toLowerCase();
    for (const [key, value] of Object.entries(env)) {
      if (key.toLowerCase() === wanted && value !== undefined) return value;
    }
    return whole;
  });
}

async function firstExistingFolder(candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => null);
    if (info?.isDirectory() === true) return candidate;
  }
  return null;
}

/** OneDrive folders by environment variable, plus any `OneDrive*` folder in the home folder. */
async function findOneDrive(home: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const candidates = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  const inHome = await readdir(home, { withFileTypes: true }).catch(() => []);
  for (const entry of inHome) {
    if (entry.isDirectory() && entry.name.toLowerCase().startsWith("onedrive")) {
      candidates.push(join(home, entry.name));
    }
  }
  const found: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if ((await firstExistingFolder([candidate])) !== null) found.push(candidate);
  }
  return found;
}

/** Runs `reg query` for the user shell folders; null when it fails or takes too long. */
export function readShellFoldersFromRegistry(env: NodeJS.ProcessEnv): Promise<Buffer | null> {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
  const program = systemRoot === undefined ? "reg" : join(systemRoot, "System32", "reg.exe");
  return new Promise((resolve) => {
    execFile(
      program,
      ["query", SHELL_FOLDERS_KEY],
      { encoding: "buffer", windowsHide: true, timeout: REGISTRY_TIMEOUT_MS },
      (error, stdout) => {
        resolve(error === null ? stdout : null);
      },
    );
  });
}
