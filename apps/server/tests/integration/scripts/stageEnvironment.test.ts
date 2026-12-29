import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const SCRIPT = new URL("../../../../../scripts/stage-environment.mjs", import.meta.url);

type Environment = Record<string, string>;
const { stageEnvironment, stageFolders } = (await import(
  /* @vite-ignore */ fileURLToPath(SCRIPT)
)) as {
  stageEnvironment: (callerEnv: Environment, home: string) => Environment;
  stageFolders: (home: string) => string[];
};

const HOME = "D:\\check\\home";

it.runIf(process.platform === "win32")(
  "checks the staged app with an empty home and nothing of the person who builds it",
  () => {
    const env = stageEnvironment(
      {
        SYSTEMROOT: "C:\\WINDOWS",
        PATHEXT: ".EXE;.CMD",
        Path: "C:\\Users\\owner\\AppData\\Roaming\\npm;C:\\Program Files\\nodejs",
        USERPROFILE: "C:\\Users\\owner",
        LocalAppData: "C:\\Users\\owner\\AppData\\Local",
        CODEX_HOME: "C:\\Users\\owner\\codex",
        CLAUDE_CONFIG_DIR: "C:\\Users\\owner\\claude",
        ANTHROPIC_API_KEY: "owner-key",
        APP_HOME_DIR: "C:\\Users\\owner",
        ELECTRON_RUN_AS_NODE: "1",
      },
      HOME,
    );

    expect(JSON.stringify(env)).not.toMatch(/owner|nodejs/i);
    expect(env).toMatchObject({ SystemRoot: "C:\\WINDOWS", PATHEXT: ".EXE;.CMD" });
    for (const name of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]) {
      expect(env[name]?.startsWith(HOME), name).toBe(true);
    }
    expect(env.PATH?.split(";").every((folder) => folder.startsWith("C:\\WINDOWS"))).toBe(true);
    expect(stageFolders(HOME)).toEqual([env.APPDATA, env.TEMP]);
    expect(Object.keys(env)).not.toContain("ELECTRON_RUN_AS_NODE");
  },
);
