import { homedir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { forgetCompileCacheFolder, ignoreProgramsInWorkingFolder, loadConfig } from "./config.js";

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"];
const NO_WEB_DIR = { fileExists: () => false };

describe("loadConfig", () => {
  it("defaults the port to 3001 when APP_PORT is unset or empty/whitespace", () => {
    expect(loadConfig({}, NO_WEB_DIR).port).toBe(3001);
    expect(loadConfig({ APP_PORT: "" }, NO_WEB_DIR).port).toBe(3001);
    expect(loadConfig({ APP_PORT: "   " }, NO_WEB_DIR).port).toBe(3001);
  });

  it("reads an integer port from APP_PORT including ephemeral 0", () => {
    expect(loadConfig({ APP_PORT: "8080" }, NO_WEB_DIR).port).toBe(8080);
    expect(loadConfig({ APP_PORT: "0" }, NO_WEB_DIR).port).toBe(0);
  });

  it("rejects a non-numeric or malformed APP_PORT", () => {
    expect(() => loadConfig({ APP_PORT: "not-a-port" }, NO_WEB_DIR)).toThrow(/APP_PORT/);
    expect(() => loadConfig({ APP_PORT: "1e3" }, NO_WEB_DIR)).toThrow(/APP_PORT/);
    expect(() => loadConfig({ APP_PORT: "-1" }, NO_WEB_DIR)).toThrow(/APP_PORT/);
  });

  it("rejects an out-of-range APP_PORT", () => {
    expect(() => loadConfig({ APP_PORT: "70000" }, NO_WEB_DIR)).toThrow(/APP_PORT/);
  });

  it("binds loopback and mints a session token by default", () => {
    const config = loadConfig({}, NO_WEB_DIR);

    expect(config.host).toBe("127.0.0.1");
    expect(config.sessionToken.length).toBeGreaterThanOrEqual(32);
    expect(config.logLevel).toBe("info");
    expect(config.webDir).toBeNull();
    expect(config.publicUrlExplicit).toBe(false);
  });

  it("auto-resolves apps/web/dist when APP_WEB_DIR is unset and index.html exists", () => {
    const checked: string[] = [];
    const config = loadConfig(
      {},
      {
        fileExists: (path) => {
          checked.push(path);
          return true;
        },
      },
    );

    expect(config.webDir).toMatch(/[/\\]apps[/\\]web[/\\]dist$/);
    expect(checked[0]).toMatch(/[/\\]apps[/\\]web[/\\]dist[/\\]index\.html$/);
  });

  it("brackets IPv6 hosts in the default publicUrl and trims trailing slashes on APP_PUBLIC_URL", () => {
    const ipv6 = loadConfig({ APP_HOST: "::1", APP_PORT: "3001" }, NO_WEB_DIR);
    expect(ipv6.publicUrl).toBe("http://[::1]:3001");
    expect(ipv6.publicUrlExplicit).toBe(false);

    const explicit = loadConfig({ APP_PUBLIC_URL: "https://chorus.example.com///" }, NO_WEB_DIR);
    expect(explicit.publicUrl).toBe("https://chorus.example.com");
    expect(explicit.publicUrlExplicit).toBe(true);
  });

  it("aligns defaultDataDir with .env.example on Windows and non-Windows platforms", () => {
    const winWithAppData = loadConfig(
      { APPDATA: "C:\\Users\\demo\\AppData\\Roaming" },
      { ...NO_WEB_DIR, platform: "win32" },
    );
    expect(winWithAppData.dataDir).toBe(join("C:\\Users\\demo\\AppData\\Roaming", "chorus"));

    const linux = loadConfig({ APPDATA: "/ignored" }, { ...NO_WEB_DIR, platform: "linux" });
    expect(linux.dataDir).toBe(join(homedir(), ".chorus"));

    const darwin = loadConfig({}, { ...NO_WEB_DIR, platform: "darwin" });
    expect(darwin.dataDir).toBe(join(homedir(), ".chorus"));
  });

  it.each(LOOPBACK_HOSTS)("allows %s without a configured token", (host) => {
    expect(() => loadConfig({ APP_HOST: host }, NO_WEB_DIR)).not.toThrow();
  });

  it("refuses to bind beyond loopback without a strong session token", () => {
    expect(() => loadConfig({ APP_HOST: "0.0.0.0" }, NO_WEB_DIR)).toThrow(/APP_SESSION_TOKEN/);
    expect(() =>
      loadConfig({ APP_HOST: "0.0.0.0", APP_SESSION_TOKEN: "short" }, NO_WEB_DIR),
    ).toThrow(/APP_SESSION_TOKEN/);
  });

  it("reads host, data dir, log level, web dir and public url from the environment", () => {
    const config = loadConfig(
      {
        APP_HOST: "192.168.1.10",
        APP_SESSION_TOKEN: "x".repeat(43),
        APP_DATA_DIR: joinForTest("data"),
        APP_LOG_LEVEL: "debug",
        APP_WEB_DIR: joinForTest("web"),
        APP_PUBLIC_URL: "https://chorus.example.com",
      },
      NO_WEB_DIR,
    );

    expect(config.host).toBe("192.168.1.10");
    expect(config.dataDir).toBe(joinForTest("data"));
    expect(config.logLevel).toBe("debug");
    expect(config.webDir).toBe(joinForTest("web"));
    expect(config.publicUrl).toBe("https://chorus.example.com");
    expect(config.publicUrlExplicit).toBe(true);
    expect(config.env.APP_SESSION_TOKEN).toBeUndefined();
  });

  it("keeps the shell protocol to itself: a server started by an agent has no shell", () => {
    const config = loadConfig({ APP_SHELL_STDIO: "1", PATH: "C:\\bin" }, NO_WEB_DIR);

    expect(config.shellStdio).toBe(true);
    expect(config.env).toEqual({ PATH: "C:\\bin" });
  });

  it("keeps the packaged desktop's ELECTRON_RUN_AS_NODE out of the environment children inherit", () => {
    const config = loadConfig(
      { ELECTRON_RUN_AS_NODE: "1", electron_run_as_node: "1", PATH: "C:\\bin" },
      NO_WEB_DIR,
    );

    expect(config.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(config.env.electron_run_as_node).toBeUndefined();
    expect(config.env.PATH).toBe("C:\\bin");
  });

  it("tells Windows to skip the working folder for this process but not for the children", () => {
    const env: NodeJS.ProcessEnv = { PATH: "C:\\bin" };

    ignoreProgramsInWorkingFolder(env);

    expect(env.NoDefaultCurrentDirectoryInExePath).toBe("1");
    expect(loadConfig(env, NO_WEB_DIR).env).toEqual({ PATH: "C:\\bin" });
  });

  it("keeps the server's own compile cache out of the environment children inherit", () => {
    const config = loadConfig(
      { NODE_COMPILE_CACHE: "C:\\data\\cache", PATH: "C:\\bin" },
      NO_WEB_DIR,
    );

    expect(config.env.NODE_COMPILE_CACHE).toBeUndefined();
    expect(config.env.PATH).toBe("C:\\bin");
  });

  it("takes the compile cache folder, and nothing else, out of an environment", () => {
    const env = { NODE_COMPILE_CACHE: "C:\\data\\cache", PATH: "C:\\bin" };
    forgetCompileCacheFolder(env);
    expect(env).toEqual({ PATH: "C:\\bin" });
  });

  it("rejects an unknown log level", () => {
    expect(() => loadConfig({ APP_LOG_LEVEL: "loud" }, NO_WEB_DIR)).toThrow(/APP_LOG_LEVEL/);
  });

  it.each(["1", "true", "TRUE", " True "])("turns shell stdio on for %j", (value) => {
    expect(loadConfig({ APP_SHELL_STDIO: value }, NO_WEB_DIR).shellStdio).toBe(true);
  });

  it.each([undefined, "", "0", "yes", "false"])(
    "leaves shell stdio off when APP_SHELL_STDIO is %j",
    (value) => {
      const env = value === undefined ? {} : { APP_SHELL_STDIO: value };
      expect(loadConfig(env, NO_WEB_DIR).shellStdio).toBe(false);
    },
  );

  it("reads the tool home folder from APP_HOME_DIR", () => {
    expect(loadConfig({ APP_HOME_DIR: " C:/uriel-home " }, NO_WEB_DIR).homeDir).toBe(
      "C:/uriel-home",
    );
  });

  it("leaves the tool home folder unset when APP_HOME_DIR is blank", () => {
    expect(loadConfig({ APP_HOME_DIR: "  " }, NO_WEB_DIR).homeDir).toBeUndefined();
    expect(loadConfig({}, NO_WEB_DIR).homeDir).toBeUndefined();
  });
});

function joinForTest(name: string): string {
  return `C:\\chorus-test\\${name}`;
}
