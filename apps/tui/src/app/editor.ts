import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

import { consoleProgram } from "@/bootstrap/systemPrograms.js";
import { withoutInterrupts } from "@/terminalAttach.js";

/**
 * The editor the owner configured, or the platform's default. A program with spaces in its path is
 * written in quotes; they are taken off here, and those of its arguments are left as they are.
 */
export function editorCommand(env: NodeJS.ProcessEnv): { command: string; args: string[] } {
  const configured = (env.VISUAL ?? env.EDITOR ?? "").trim();
  if (configured !== "") {
    const [, program = configured, rest = ""] =
      /^((?:"[^"]*"|[^\s"])+)\s*(.*)$/s.exec(configured) ?? [];
    return {
      command: program.replaceAll('"', ""),
      args: rest === "" ? [] : rest.split(/\s+/),
    };
  }
  return process.platform === "win32"
    ? { command: "notepad.exe", args: [] }
    : { command: "vi", args: [] };
}

/** The name for a copy of `title`, in which no shell finds anything to act on. */
function copyName(title: string): string {
  return basename(title).replace(/[^\w.-]/g, "_") || "note.md";
}

/** Writes an edit that could not be saved to a file that stays, and returns its path. */
export function keepEdit(title: string, text: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "uriel-unsaved-")), copyName(title));
  writeFileSync(file, text, "utf8");
  return file;
}

/**
 * Opens a copy of `text` in the owner's editor and waits for it. Returns what was saved, or null
 * when nothing changed. Throws when the editor could not do its work.
 */
export async function editInEditor(
  title: string,
  text: string,
  env: NodeJS.ProcessEnv,
  spawnFn: typeof spawn = spawn,
): Promise<string | null> {
  const editor = editorCommand(env);
  const isPath = /[\\/]/.test(editor.command);
  const program = consoleProgram(isPath ? resolve(editor.command) : editor.command, env);
  const dir = mkdtempSync(join(tmpdir(), "uriel-edit-"));
  const file = join(dir, copyName(title));
  try {
    writeFileSync(file, text, "utf8");
    const code = await withoutInterrupts(
      () =>
        new Promise<number | null>((resolve, reject) => {
          // Node joins the arguments for the shell without quoting them, and the folder for temporary
          // files often holds the owner's name: at a space the path would fall apart.
          const target = program.shell === false ? file : `"${file}"`;
          const child = spawnFn(program.file, [...editor.args, target], {
            stdio: "inherit",
            shell: program.shell,
            // An editor's .cmd file may start another program by name, and Windows would look for it
            // in the current folder first. `program.env` prevents that too, but an editor with a
            // window keeps its environment, and hands it to its own terminals, long after this edit.
            ...(process.platform === "win32" ? { cwd: homedir() } : {}),
          });
          child.once("exit", (exitCode) => resolve(exitCode));
          child.once("error", (error) => {
            reject(new Error(`Could not start ${editor.command}: ${error.message}`));
          });
        }),
    );
    const saved = readFileSync(file, "utf8");
    if (saved !== text) return saved;
    if (code !== null && code !== 0) {
      throw new Error(`${editor.command} ended with exit code ${code} and changed nothing.`);
    }
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
