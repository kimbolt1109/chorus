import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Claude Code and Codex call a hook that is asked before a tool runs by the same name. */
const GUARD = /PreToolUse/;
/** What a program that adds hooks to Claude Code calls it. */
const GUARD_IN_PROGRAM = /PreToolUse|tool\.call/;
const HOOKS_FILE = join("hooks", "hooks.json");

/** Whether a file names a hook that can stop a tool. Yes as well when it cannot be opened. */
export async function namesGuardHook(path: string): Promise<boolean> {
  const text = await textOf(path);
  return text === null || GUARD.test(text);
}

/**
 * Whether a plugin in `root` brings a hook that can stop a tool. Claude Code and Codex lay plugins
 * out alike and differ in where the manifest is. Yes as well when a file cannot be opened.
 */
export async function bringsGuardHook(root: string, manifest: string): Promise<boolean> {
  const own = await textOf(join(root, manifest));
  const hooks = fieldOf(own, "hooks") ?? [];
  const files = [HOOKS_FILE, ...namesIn(hooks)];
  const texts = await Promise.all(files.map((file) => textOf(join(root, file))));
  const modules = texts.flatMap((text, index) =>
    namesIn(fieldOf(text, "modules")).map((path) => join(root, dirname(files[index] ?? ""), path)),
  );
  const programs = await Promise.all(modules.map(textOf));
  return (
    [own, ...texts, ...programs].includes(null) ||
    [JSON.stringify(hooks), ...texts].some((text) => GUARD.test(text ?? "")) ||
    programs.some((text) => GUARD_IN_PROGRAM.test(text ?? ""))
  );
}

/** Empty without such a file, and null when it is there and cannot be opened. */
async function textOf(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    return code === "ENOENT" || code === "ENOTDIR" ? "" : null;
  }
}

function fieldOf(text: string | null, name: string): unknown {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)[name]
      : undefined;
  } catch {
    return undefined;
  }
}

function namesIn(value: unknown): string[] {
  return [value].flat().filter((entry) => typeof entry === "string");
}
