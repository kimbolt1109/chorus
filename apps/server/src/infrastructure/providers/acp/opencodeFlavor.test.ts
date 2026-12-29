import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProviderProfile } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CliProcess, SpawnCliOptions } from "@/infrastructure/process/cliProcess.js";
import type { AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import type { CliContext } from "@/infrastructure/providers/acp/cliCommand.js";
import { opencodeFlavor } from "@/infrastructure/providers/acp/opencodeFlavor.js";
import type { AdapterDeps } from "@/infrastructure/providers/adapterDeps.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";

const PROFILE: ProviderProfile = {
  id: "opencode-main",
  kind: "acp",
  label: "opencode",
  binaryPath: null,
  enabled: true,
  flavor: "opencode",
  lean: false,
  maxConcurrentSessions: 2,
};

const NO_FACTS: AgentFacts = {
  name: null,
  version: null,
  canResume: false,
  canLoad: false,
  canFork: false,
  acceptsImages: false,
  advertisesHttpMcp: false,
  advertisesSystemPromptAppend: false,
};

function depsWithEnv(env: Record<string, string | undefined>): AdapterDeps {
  return depsStub({ env });
}

describe("opencode flavor", () => {
  it("offers auto and a read-only plan mode, and no other", () => {
    expect(opencodeFlavor.capabilities()).toMatchObject({
      permissionModes: ["auto", "plan"],
      supportsModeSwitch: false,
      supportsSystemPromptAppend: false,
      reportsQuota: false,
      supportsSteer: false,
    });
    expect(opencodeFlavor.mapMode("auto")).toEqual({ level: null, sessionModes: ["build"] });
    expect(opencodeFlavor.mapMode("plan")).toEqual({
      level: "read-only",
      sessionModes: ["plan"],
      readOnly: true,
    });
    expect(opencodeFlavor.mapMode("ask")).toBeNull();
    expect(opencodeFlavor.mapMode("edits")).toBeNull();
    expect(opencodeFlavor.mapMode("full")).toBeNull();
  });

  it("launches `opencode acp` with the caller's environment untouched", () => {
    const env = { PATH: "x" };
    const spec = opencodeFlavor.launch({
      profile: PROFILE,
      deps: depsStub({ env }),
      binary: "C:\\npm\\opencode.exe",
      mode: { level: null, sessionModes: null },
    });
    expect(spec).toEqual({ command: "C:\\npm\\opencode.exe", args: ["acp"], env });
  });

  it("launches a read-only session with the deny-by-default rules added to the environment", () => {
    const env = { PATH: "x", OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: "a/b" }) };
    const mode = opencodeFlavor.mapMode("plan");
    if (mode === null) throw new Error("plan must map");
    const spec = opencodeFlavor.launch({
      profile: PROFILE,
      deps: depsStub({ env }),
      binary: "C:\\npm\\opencode.exe",
      mode,
    });
    expect(spec.args).toEqual(["acp"]);
    expect(spec.env.PATH).toBe("x");
    const inline = JSON.parse(spec.env.OPENCODE_CONFIG_CONTENT ?? "") as {
      model: string;
      permissions: Array<{ action: string; resource: string; effect: string }>;
    };
    expect(inline.model).toBe("a/b");
    expect(inline.permissions[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
    expect(env.OPENCODE_CONFIG_CONTENT).toBe(JSON.stringify({ model: "a/b" }));
  });

  it.each([
    ["edit", "Always allow every file change, in any folder, for sessions in this repository"],
    ["fetch", "Always allow pages of this site, for sessions in this repository"],
    [undefined, "Always allow requests like this, for sessions in this repository"],
  ])("says what an always for a %s request covers", (kind, label) => {
    expect(opencodeFlavor.nameLastingGrant?.({ toolCallId: "t", kind })).toBe(label);
  });

  it.each([
    // OpenCode 2.6.6 saves `Remove-Item *` and `node *` for these.
    ["Remove-Item a.txt", "every Remove-Item command"],
    ["node scripts/build.js", "every node command"],
    ["whoami", "every whoami command"],
    // It saves `git push *` and `npm run dev *`, but `rm *` for a folder that looks the same.
    ["git push origin main", "git commands like this, with any options"],
    ["npm run dev", "npm commands like this, with any options"],
    ["rm build", "rm commands like this, with any options"],
    // One rule for each program, or a program that has no plain name.
    ["Get-Date; python x.py", "every program in this command, with any options"],
    ["echo $(tasklist)", "every program in this command, with any options"],
    ["git status\nRemove-Item a.txt", "every program in this command, with any options"],
    ["& 'C:/tools/x.exe' /all", "every program in this command, with any options"],
    ["TOKEN=1 node a.js", "every program in this command, with any options"],
    [undefined, "every program in this command, with any options"],
  ])("names the program that an always for %j covers, and that any file is", (command, what) => {
    const toolCall = { toolCallId: "t", kind: "execute", rawInput: { command } };
    expect(opencodeFlavor.nameLastingGrant?.(toolCall)).toBe(
      `Always allow ${what}, on any file, for sessions in this repository`,
    );
  });

  describe("refuseMode", () => {
    const readOnly = { level: "read-only", sessionModes: ["plan"], readOnly: true };
    const facts = (version: string | null): AgentFacts => ({ ...NO_FACTS, version });

    it("trusts read-only mode from 2.4.6 up to, not including, 3.0.0", () => {
      for (const version of ["2.4.6", "2.4.10", "2.5.0", "2.9.0", "2.10.1", "2.4.7-beta.1"]) {
        expect(opencodeFlavor.refuseMode?.(facts(version), readOnly)).toBeNull();
      }
    });

    it("refuses read-only mode on an older release, on 3.x, and on one that reports no version", () => {
      for (const version of ["2.4.5", "2.3.9", "1.9.0", "3.0.0", "3.1.2", "2.4", "nightly", null]) {
        expect(opencodeFlavor.refuseMode?.(facts(version), readOnly)).toMatch(
          /read-only mode needs OpenCode 2\.4\.6 or newer, below 3\.0\.0/,
        );
      }
    });

    it("says which version it was given", () => {
      expect(opencodeFlavor.refuseMode?.(facts("3.0.0"), readOnly)).toContain("reports 3.0.0");
      expect(opencodeFlavor.refuseMode?.(facts(null), readOnly)).toContain("reports no version");
    });

    it("lets auto mode open on any release", () => {
      const auto = { level: null, sessionModes: ["build"] };
      expect(opencodeFlavor.refuseMode?.(facts("1.0.0"), auto)).toBeNull();
    });
  });

  it("has no quota call and finds no failure in a reply", async () => {
    await expect(
      opencodeFlavor.readQuota({
        deps: depsWithEnv({}),
        binary: "x",
        profileId: "p",
        timeoutMs: 10,
      }),
    ).resolves.toBeNull();
    expect(
      opencodeFlavor.classifyReply({
        text: "Individual quota reached",
        stopReason: "end_turn",
        toolCallCount: 0,
        model: null,
        now: "2026-12-05T20:00:00.000Z",
      }),
    ).toBeNull();
    expect(opencodeFlavor.systemPromptMeta("x", NO_FACTS)).toBeUndefined();
  });

  describe("findBinary", () => {
    let root: string;
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), "chorus-oc-"));
    });
    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it("uses the profile's own path whatever it is", () => {
      const profile = { ...PROFILE, binaryPath: "C:\\x\\opencode.exe" };
      expect(opencodeFlavor.findBinary(profile, depsWithEnv({}))).toBe("C:\\x\\opencode.exe");
    });

    it.runIf(process.platform === "win32")(
      "looks inside the npm package when PATH only has the .cmd shim",
      () => {
        const shims = join(root, "npm");
        const bin = join(shims, "node_modules", "@opencode", "cli", "bin");
        mkdirSync(bin, { recursive: true });
        writeFileSync(join(shims, "opencode.cmd"), "");
        writeFileSync(join(bin, "opencode.exe"), "");
        expect(
          opencodeFlavor.findBinary(PROFILE, depsWithEnv({ PATH: shims, APPDATA: root })),
        ).toBe(join(bin, "opencode.exe"));
      },
    );

    it("reports null when opencode is nowhere", () => {
      expect(
        opencodeFlavor.findBinary(PROFILE, depsWithEnv({ PATH: "", APPDATA: root })),
      ).toBeNull();
    });
  });

  describe("probe", () => {
    const AUTH = [
      "Alibaba Token Plan  Alibaba Token Plan          stored",
      "OpenCode            Personal                    stored",
      "Z.AI                API key                     stored",
    ];
    const MODELS = [
      "alibaba-token-plan/deepseek-v4-pro",
      "deeprelay/some-model",
      "opencode-go/muse-ember-1.1-free",
      "opencode/big-pickle",
      "zai/glm-4.5",
    ];

    interface Answer {
      lines?: string[];
      code?: number;
      stderr?: string;
      hang?: boolean;
      throws?: boolean;
    }

    let dataDir: string;
    beforeEach(() => {
      dataDir = mkdtempSync(join(tmpdir(), "chorus-oc-probe-"));
    });
    afterEach(() => {
      rmSync(dataDir, { recursive: true, force: true });
    });

    function fakeProcess(answer: Answer, onEnd: () => void): CliProcess {
      const exited = Promise.resolve({ code: answer.code ?? 0, signal: null });
      return {
        pid: 1,
        lines: (async function* () {
          if (answer.hang === true) await new Promise(() => undefined);
          for (const line of answer.lines ?? []) yield line;
        })(),
        write: () => undefined,
        closeStdin: () => undefined,
        stderrTail: () => answer.stderr ?? "",
        exited,
        terminate: () => {
          onEnd();
          return exited;
        },
      };
    }

    /** A context whose spawns are recorded by their arguments and answered from `answers`. */
    function probeContext(answers: Record<string, Answer>, timeoutMs = 5000) {
      const spawned: string[][] = [];
      const specs: SpawnCliOptions[] = [];
      const ended: string[] = [];
      const deps = depsStub({
        dataDir,
        env: { OPENCODE_PASSWORD: "the owner's" },
        spawn: (spec) => {
          spawned.push(spec.args);
          specs.push(spec);
          const command = spec.args.join(" ");
          const answer = answers[command];
          if (answer === undefined) throw new Error(`unexpected command: ${spec.args.join(" ")}`);
          if (answer.throws === true) throw new Error("spawn EACCES");
          return fakeProcess(answer, () => ended.push(command));
        },
      });
      const context: CliContext = { deps, binary: "opencode", profileId: "opencode", timeoutMs };
      return { context, spawned, specs, ended };
    }

    const HEALTHY: Record<string, Answer> = {
      "--version": { lines: ["opencode v2.4.6"] },
      "models --standalone": { lines: MODELS },
      "auth list --standalone": { lines: AUTH },
    };

    const SERVE = "serve --stdio --port 0";
    const URL = "http://127.0.0.1:60242";
    const current = {
      ...HEALTHY,
      "--version": { lines: ["opencode v2.6.6"] },
      [SERVE]: { lines: [`{"url":"${URL}"}`] },
    };
    const metadata = () => `api model.list --param location[directory]=${dataDir} --server ${URL}`;

    // Without a server of its own the command starts OpenCode's shared service, which stays.
    it("asks a private server for the efforts, which only it can sign in to", async () => {
      const data = MODELS.map((id) => ({
        providerID: id.split("/")[0],
        id: id.slice(id.indexOf("/") + 1),
        variants: [{ id: "high" }],
      }));
      const { context, specs, ended } = probeContext({
        ...current,
        [metadata()]: { lines: [JSON.stringify({ data })] },
      });
      const result = await opencodeFlavor.probe(context);
      expect(result.models.every(({ efforts }) => efforts.includes("high"))).toBe(true);
      const [server, call] = specs.slice(-2);
      expect(server?.args.join(" ")).toBe(SERVE);
      const password = server?.env.OPENCODE_PASSWORD ?? "";
      expect(password.length).toBeGreaterThan(30);
      expect(call?.env.OPENCODE_PASSWORD).toBe(password);
      expect(JSON.stringify([result, specs.map(({ args }) => args)])).not.toContain(password);
      expect(ended).toEqual([SERVE]);
    });

    it.each([
      ["the call fails", { code: 1 }, {}],
      ["the call cannot start", { throws: true }, {}],
      ["the call hangs", { hang: true }, {}],
      ["the server names no address", {}, { lines: ["hello"] }],
      ["the server says nothing", {}, { hang: true }],
    ])("ends the private server when %s", async (_, call: Answer, server: Answer) => {
      const answers = { ...current, [metadata()]: call, [SERVE]: { ...current[SERVE], ...server } };
      const { context, ended } = probeContext(answers, 150);
      const result = await opencodeFlavor.probe(context);
      expect(result.models).toHaveLength(MODELS.length);
      expect(result.warnings).toEqual([expect.stringContaining("model.list")]);
      expect(ended).toContain(SERVE);
    });

    it("reads only supported efforts for each exact vendor and model after a cold start", async () => {
      const ids = ["opencode-go/muse", "opencode/muse", "openrouter/meta/muse", "opencode/plain"];
      const data = [
        { providerID: "opencode", id: "muse", variants: [{ id: "none" }, { id: "thinking" }] },
        {
          providerID: "opencode-go",
          id: "muse",
          variants: [
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "max",
            "custom",
            "default",
          ].map((id) => ({ id, settings: { secret: "private-config" } })),
        },
        { providerID: "openrouter", id: "meta/muse", variants: [{ id: "high" }] },
        { providerID: "opencode", id: "plain", variants: [] },
        { providerID: "opencode", id: "extra", variants: [{ id: "max" }] },
      ];
      let reads = 0;
      const { context } = probeContext({
        ...current,
        "models --standalone": { lines: ids },
        get [metadata()]() {
          reads++;
          return { lines: [JSON.stringify({ data: reads === 1 ? [] : data })] };
        },
      });
      const result = await opencodeFlavor.probe(context);
      expect(result.warnings).toEqual([]);
      expect(reads).toBe(2);
      expect(result.models.map(({ id, efforts }) => [id, efforts])).toEqual([
        [ids[0], ["minimal", "low", "medium", "high", "xhigh", "max"]],
        [ids[1], ["none", "thinking"]],
        [ids[3], []],
        [ids[2], ["high"]],
      ]);
      expect(result.models.every((model) => model.defaultEffort === undefined)).toBe(true);
      expect(JSON.stringify(result)).not.toContain("private-config");
    });

    it("waits for the last vendor when a cold snapshot is only partly populated", async () => {
      const model = (providerID: string, id: string) => ({
        providerID,
        id,
        variants: [{ id: "low" }],
      });
      const data = [model("opencode-go", "a"), model("custom", "b")];
      let reads = 0;
      const { context } = probeContext({
        ...current,
        "models --standalone": { lines: ["opencode-go/a", "custom/b"] },
        get [metadata()]() {
          return { lines: [JSON.stringify({ data: data.slice(0, reads++) })] };
        },
      });
      const result = await opencodeFlavor.probe(context);
      expect(result.models.map((model) => model.efforts)).toEqual([["low"], ["low"]]);
      expect(reads).toBe(3);
      expect(result.warnings).toEqual([]);
    });

    it("enriches flat model lists when auth fails, retaining IDs missing from metadata", async () => {
      const data = [{ providerID: "zai", id: "glm-4.5", variants: [{ id: "max" }] }];
      const { context } = probeContext({
        ...current,
        "auth list --standalone": { code: 1 },
        [metadata()]: { lines: [JSON.stringify({ data })] },
      });
      const result = await opencodeFlavor.probe(context);
      expect(result.groups).toBeUndefined();
      expect(result.models.map((model) => model.id)).toEqual(MODELS);
      expect(result.models.map((model) => model.efforts)).toEqual([[], [], [], [], ["max"]]);
    });

    it.each([
      { lines: ["private-config invalid json"] },
      { lines: ['{"data":[]}'] },
      { code: 1, stderr: "private-config" },
      { throws: true },
      { hang: true },
    ])("keeps the usable catalogue and a safe warning on metadata failure %j", async (answer) => {
      const { context } = probeContext({ ...current, [metadata()]: answer }, 150);
      const result = await opencodeFlavor.probe(context);
      expect(result.signedIn).toBe("yes");
      expect(result.models).toHaveLength(MODELS.length);
      expect(result.models.every((model) => model.efforts.length === 0)).toBe(true);
      expect(result.warnings.join(" ")).toMatch(/effort|variant|model\.list/i);
      expect(JSON.stringify(result)).not.toContain("private-config");
    });

    it("starts the version, model and credential commands together, not one after another", async () => {
      const { context, spawned } = probeContext(HEALTHY);
      const pending = opencodeFlavor.probe(context);
      expect(spawned).toEqual([
        ["--version"],
        ["models", "--standalone"],
        ["auth", "list", "--standalone"],
      ]);
      await pending;
    });

    it("reports signed in, vendor groups and connected vendors' models first", async () => {
      const { context } = probeContext(HEALTHY);
      const result = await opencodeFlavor.probe(context);
      expect(result.version).toBe("2.4.6");
      expect(result.warnings).toEqual([]);
      expect(result.signedIn).toBe("yes");
      expect(result.groups).toEqual([
        { id: "alibaba-token-plan", label: "Alibaba Token Plan", connected: true },
        { id: "opencode-go", label: "OpenCode Go", connected: true },
        { id: "opencode", label: "OpenCode", connected: true },
        { id: "zai", label: "Z.AI", connected: true },
        { id: "deeprelay", label: "Deeprelay", connected: false },
      ]);
      expect(result.models.map((model) => model.id)).toEqual([
        "alibaba-token-plan/deepseek-v4-pro",
        "opencode-go/muse-ember-1.1-free",
        "opencode/big-pickle",
        "zai/glm-4.5",
        "deeprelay/some-model",
      ]);
      expect(result.models[1]).toMatchObject({
        label: "muse-ember-1.1-free",
        group: "opencode-go",
      });
    });

    it("leaves sign-in unknown, with a warning, when the credential list is empty", async () => {
      const { context } = probeContext({ ...HEALTHY, "auth list --standalone": { lines: [] } });
      const result = await opencodeFlavor.probe(context);
      expect(result.signedIn).toBe("unknown");
      expect(result.warnings).toEqual([expect.stringContaining("shows no credentials")]);
      expect(result.groups?.every((group) => !group.connected)).toBe(true);
      expect(result.models).toHaveLength(MODELS.length);
    });

    it("leaves sign-in unknown, with a warning, when no credential matches a vendor in the catalog", async () => {
      const { context } = probeContext({
        ...HEALTHY,
        "auth list --standalone": { lines: ["Anthropic  API key  stored"] },
      });
      const result = await opencodeFlavor.probe(context);
      expect(result.signedIn).toBe("unknown");
      expect(result.warnings).toEqual([
        "opencode auth list shows 1 credential, but none matches a vendor in the model catalog",
      ]);
    });

    it("keeps a flat model list and a warning when the credential list fails", async () => {
      const { context } = probeContext({
        ...HEALTHY,
        "auth list --standalone": { code: 1, stderr: "boom token=abc123" },
      });
      const result = await opencodeFlavor.probe(context);
      expect(result.version).toBe("2.4.6");
      expect(result.signedIn).toBeUndefined();
      expect(result.groups).toBeUndefined();
      expect(result.models.map((model) => model.id)).toEqual(MODELS);
      expect(result.models.every((model) => model.group === undefined)).toBe(true);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain("opencode auth list failed (exit 1)");
      expect(result.warnings[0]).not.toContain("abc123");
    });

    it("keeps a flat model list and a warning when the credential list hangs", async () => {
      const { context } = probeContext(
        { ...HEALTHY, "auth list --standalone": { hang: true } },
        200,
      );
      const result = await opencodeFlavor.probe(context);
      expect(result.signedIn).toBeUndefined();
      expect(result.models).toHaveLength(MODELS.length);
      expect(result.warnings).toEqual(["opencode auth list did not finish within 200 ms"]);
    });

    it("keeps the models and a warning when the credential command cannot be started", async () => {
      const { context } = probeContext({ ...HEALTHY, "auth list --standalone": { throws: true } });
      const result = await opencodeFlavor.probe(context);
      expect(result.signedIn).toBeUndefined();
      expect(result.models).toHaveLength(MODELS.length);
      expect(result.warnings).toEqual(["opencode auth list could not run: spawn EACCES"]);
    });

    it("keeps the version and a warning when the model list fails", async () => {
      const { context } = probeContext({
        ...HEALTHY,
        "models --standalone": { code: 2, stderr: "Unknown option --standalone" },
      });
      const result = await opencodeFlavor.probe(context);
      expect(result).toMatchObject({ version: "2.4.6", models: [] });
      expect(result.signedIn).toBeUndefined();
      expect(result.warnings).toEqual([expect.stringContaining("opencode models failed (exit 2)")]);
    });

    it("reports nothing but the warning when the version cannot be read", async () => {
      const { context } = probeContext({ ...HEALTHY, "--version": { code: 4, stderr: "bad" } });
      const result = await opencodeFlavor.probe(context);
      expect(result.version).toBeNull();
      expect(result.models).toEqual([]);
      expect(result.signedIn).toBeUndefined();
      expect(result.warnings).toEqual([expect.stringContaining("--version failed (exit 4)")]);
    });
  });
});
