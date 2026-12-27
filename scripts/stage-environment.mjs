// The environment package-shell.mjs checks the staged app in: Windows itself, an empty home and
// nothing of the person who runs the script. With their own, the staged server would read their
// usage files and start the agent CLIs it finds in their folders.
import { join, parse } from "node:path";

const WINDOWS_OWN = [
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "PATHEXT",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
];

/** The folders of `stageEnvironment` that must be there before a program starts in it. */
export function stageFolders(home) {
  return [join(home, "AppData", "Roaming"), join(home, "AppData", "Local", "Temp")];
}

/**
 * `home` is an empty folder; `callerEnv` is only asked for what belongs to Windows. HOMEDRIVE and
 * HOMEPATH are named because Node hands a program its own when they are missing.
 */
export function stageEnvironment(callerEnv, home) {
  const names = new Map(Object.keys(callerEnv).map((name) => [name.toUpperCase(), name]));
  const env = {};
  for (const name of WINDOWS_OWN) {
    const value = callerEnv[names.get(name.toUpperCase())];
    if (value !== undefined) env[name] = value;
  }
  const system = env.SystemRoot ?? "C:\\Windows";
  const [roaming, temp] = stageFolders(home);
  const drive = parse(home).root.slice(0, 2);
  return {
    ...env,
    PATH: [
      join(system, "System32"),
      system,
      join(system, "System32", "Wbem"),
      join(system, "System32", "WindowsPowerShell", "v1.0"),
    ].join(";"),
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: drive,
    HOMEPATH: home.slice(drive.length),
    APPDATA: roaming,
    LOCALAPPDATA: join(home, "AppData", "Local"),
    TEMP: temp,
    TMP: temp,
  };
}
