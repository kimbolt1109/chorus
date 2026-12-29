import { win32 } from "node:path";

const DEFAULT_WINDOWS_DIRECTORY = "C:\\Windows";

const PROGRAM_FILES = {
  cmd: "cmd.exe",
  icacls: "icacls.exe",
  netstat: "netstat.exe",
  powershell: "WindowsPowerShell\\v1.0\\powershell.exe",
  reg: "reg.exe",
  taskkill: "taskkill.exe",
  where: "where.exe",
} as const;

export type WindowsProgram = keyof typeof PROGRAM_FILES;

let windowsDirectory = DEFAULT_WINDOWS_DIRECTORY;

/** Told once at startup, from the loaded config; anything but a full path leaves `C:\Windows`. */
export function setWindowsDirectory(directory: string | undefined): void {
  const wanted = directory?.trim() ?? "";
  windowsDirectory = /^[a-z]:\\/i.test(wanted) ? wanted : DEFAULT_WINDOWS_DIRECTORY;
}

/**
 * Full path of a program that ships with Windows. Windows looks for a bare name in the folder the
 * server was started from before it looks in System32, so a bare name would run a file planted there.
 */
export function windowsProgram(name: WindowsProgram): string {
  return win32.join(windowsDirectory, "System32", PROGRAM_FILES[name]);
}
