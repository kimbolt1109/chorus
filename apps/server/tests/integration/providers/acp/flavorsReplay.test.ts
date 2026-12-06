import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ValidationError } from "@chorus/core";

import { createAcpAdapter } from "@/infrastructure/providers/acp/acpAdapter.js";
import { sessionContractViolations } from "@tests/support/sessionContract.js";

import {
  EventLog,
  GENERIC_BINARY,
  GENERIC_SPAWN,
  OPENCODE_BINARY,
  OPENCODE_SPAWN,
  agyProfile,
  createHarness,
  exitCodes,
  openOptions,
  type Harness,
  type HarnessOptions,
} from "./harness.js";

vi.setConfig({ testTimeout: 30_000 });

const harnesses: Harness[] = [];
const scratch: string[] = [];

function start(options: HarnessOptions): Harness {
  const harness = createHarness(options);
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.cleanup();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OPENCODE_MODEL = "switchboard_<id>/deepseek/deepseek-v4.1-flash";

function opencodeProfile() {
  return agyProfile({
    id: "opencode-main",
    label: "opencode",
    flavor: "opencode",
    binaryPath: OPENCODE_BINARY,
  });
}

describe("opencode over ACP", () => {
  it("handshakes with `opencode acp` and reads its config from configOptions", async () => {
    const harness = start({ transcripts: ["opencode-handshake"], spawns: [OPENCODE_SPAWN] });
    const adapter = createAcpAdapter(opencodeProfile(), harness.deps);
    const session = await adapter.open(
      openOptions({ model: { model: OPENCODE_MODEL }, mode: "auto" }),
    );
    const log = new EventLog(session);

    const [spawn] = harness.spawned;
    expect(spawn?.command).toBe("C:\\fake\\bin\\opencode.exe");
    expect(spawn?.args).toEqual(["acp"]);
    expect(spawn?.removeEnv).toBeUndefined();
    expect(session.nativeSessionId()).toBe("ses_db8fc5dc1ffe7wK7M3CiwW5UAs");
    expect(session.capabilities).toMatchObject({
      permissionModes: ["auto"],
      supportsModeSwitch: false,
      supportsSystemPromptAppend: false,
      reportsQuota: false,
    });
    await session.close();
    await log.ended;
    expect(await exitCodes(harness)).toEqual([0]);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });

  it("offers only auto and has no quota call", async () => {
    const harness = start({ transcripts: [], spawns: [] });
    const adapter = createAcpAdapter(opencodeProfile(), harness.deps);
    expect(adapter.capabilities().permissionModes).toEqual(["auto"]);
    await expect(
      adapter.open(openOptions({ model: { model: OPENCODE_MODEL }, mode: "plan" })),
    ).rejects.toThrow(ValidationError);
    await expect(
      adapter.open(openOptions({ model: { model: OPENCODE_MODEL }, mode: "ask" })),
    ).rejects.toThrow(ValidationError);
    expect(await adapter.readQuota()).toBeNull();
  });

  it.runIf(process.platform === "win32")(
    "finds opencode.exe inside its npm package when only a .cmd shim is on PATH",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "chorus-opencode-"));
      scratch.push(root);
      const bin = join(root, "npm", "node_modules", "@opencode", "cli", "bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "opencode.exe"), "");
      writeFileSync(join(root, "npm", "opencode.cmd"), "");
      const harness = start({
        transcripts: ["opencode-handshake"],
        spawns: [{ command: join(bin, "opencode.exe"), args: ["acp"] }],
        env: { APPDATA: root },
      });
      harness.deps.env.PATH = join(root, "npm");
      const adapter = createAcpAdapter({ ...opencodeProfile(), binaryPath: null }, harness.deps);
      const session = await adapter.open(
        openOptions({ model: { model: OPENCODE_MODEL }, mode: "auto" }),
      );
      const log = new EventLog(session);
      expect(harness.spawned[0]?.command).toBe(join(bin, "opencode.exe"));
      await session.close();
      await log.ended;
      expect(await exitCodes(harness)).toEqual([0]);
      expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
    },
  );
});

describe("a generic ACP agent", () => {
  it("falls back to session/load when the agent does not advertise resume", async () => {
    const harness = start({ transcripts: ["load-without-resume"], spawns: [GENERIC_SPAWN] });
    const profile = agyProfile({ flavor: undefined, binaryPath: GENERIC_BINARY });
    const adapter = createAcpAdapter(profile, harness.deps);
    expect(adapter.capabilities()).toMatchObject({
      permissionModes: ["auto"],
      supportsResume: false,
      supportsFork: false,
    });

    const session = await adapter.open(
      openOptions({
        model: { model: "gemini-4-neon", effort: "high" },
        mode: "auto",
        resume: { nativeSessionId: "d2f7bfb4-25d7-4626-a54e-415c79977069", fork: false },
      }),
    );
    const log = new EventLog(session);

    expect(harness.spawned[0]?.args).toEqual(["acp"]);
    expect(session.nativeSessionId()).toBe("d2f7bfb4-25d7-4626-a54e-415c79977069");
    expect(session.capabilities).toMatchObject({
      supportsResume: true,
      supportsFork: true,
      supportsImages: true,
      supportsModelSwitch: true,
      supportsModeSwitch: false,
      supportsSystemPromptAppend: false,
    });
    await session.close();
    await log.ended;
    expect(await exitCodes(harness)).toEqual([0]);
    expect(sessionContractViolations(log.events, { turns: 0 })).toEqual([]);
  });

  it("refuses modes it cannot enforce and has no quota call", async () => {
    const harness = start({ transcripts: [], spawns: [] });
    const profile = agyProfile({ flavor: undefined, binaryPath: GENERIC_BINARY });
    const adapter = createAcpAdapter(profile, harness.deps);
    await expect(
      adapter.open(openOptions({ model: { model: "x" }, mode: "full" })),
    ).rejects.toThrow(ValidationError);
    expect(await adapter.readQuota()).toBeNull();
  });
});

describe("the adapter factory", () => {
  it("rejects a profile of another kind", () => {
    const harness = start({ transcripts: [], spawns: [] });
    expect(() => createAcpAdapter(agyProfile({ kind: "codex" }), harness.deps)).toThrow(
      ValidationError,
    );
  });
});
