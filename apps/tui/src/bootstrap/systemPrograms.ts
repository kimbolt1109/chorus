import { win32 } from "node:path";

const PROGRAMS = {
  cmd: "cmd.exe",
  powershell: "WindowsPowerShell\\v1.0\\powershell.exe",
  taskkill: "taskkill.exe",
} as const;

/**
 * Full path of a program that ships with Windows. Windows looks in the current folder before PATH,
 * so a bare name would run a file of that name from whatever repository `uriel` was typed in.
 */
export function systemProgram(name: keyof typeof PROGRAMS, env: NodeJS.ProcessEnv): string {
  const root = Object.entries(env).find(
    ([key, value]) => key.toLowerCase() === "systemroot" && value !== undefined && value !== "",
  )?.[1];
  return win32.join(root ?? "C:\\Windows", "System32", PROGRAMS[name]);
}
