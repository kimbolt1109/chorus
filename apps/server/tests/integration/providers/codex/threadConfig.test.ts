import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

import type { OpenSessionOptions, ProviderProfile } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import type { CliExit, CliProcess } from "@/infrastructure/process/cliProcess.js";
import { createCodexAdapter } from "@/infrastructure/providers/codex/codexAdapter.js";
import { AsyncQueue } from "@/lib/asyncQueue.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";
import { recordingLogger } from "@tests/support/loggers.js";

interface Request {
  id?: number;
  method: string;
  params?: Record<string, unknown>;
}

/**
 * An app-server that opens any thread. It answers `config/read` with `config` and `hooks/list` with
 * `hooks`, or refuses them.
 */
class ScriptedCodex implements CliProcess {
  readonly pid = -1;
  readonly received: Request[] = [];
  private readonly queue = new AsyncQueue<string>();
  readonly lines: AsyncIterable<string> = this.queue;
  private markExited: (exit: CliExit) => void = () => undefined;
  readonly exited = new Promise<CliExit>((resolve) => {
    this.markExited = resolve;
  });

  constructor(
    private readonly config: Record<string, unknown> | null,
    private readonly hooks: object[] | null = null,
  ) {}

  write(line: string): void {
    const request = JSON.parse(line) as Request;
    this.received.push(request);
    if (request.id === undefined) return;
    this.queue.push(JSON.stringify({ id: request.id, ...this.reply(request) }));
  }

  private reply({ method }: Request): Record<string, unknown> {
    if (method === "initialize") return { result: { userAgent: "chorus/0.180.0 (test)" } };
    if (method === "hooks/list") {
      return this.hooks === null
        ? { error: { code: -32601, message: "unknown method" } }
        : { result: { data: [{ hooks: this.hooks }] } };
    }
    if (method !== "config/read") {
      return { result: { thread: { id: "thread-1" }, instructionSources: ["C:\\repo\\RULES.md"] } };
    }
    return this.config === null
      ? { error: { code: -32601, message: "unknown method" } }
      : { result: { config: this.config } };
  }

  closeStdin(): void {}

  stderrTail(): string {
    return "";
  }

  terminate(): Promise<CliExit> {
    this.queue.end();
    this.markExited({ code: 0, signal: null });
    return this.exited;
  }
}

function repository(...files: string[]): string {
  const root = createTempDir("chorus-codex-");
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, "app"));
  for (const file of files) writeFileSync(join(root, file), "Use pnpm.\n");
  return root;
}

afterEach(removeTempDirs);

const profile: ProviderProfile = {
  id: "codex-test",
  kind: "codex",
  label: "Codex",
  binaryPath: process.execPath,
  enabled: true,
  lean: false,
  maxConcurrentSessions: 1,
};

/** Opens a session and says which rule files Codex was told to fall back to. */
async function open(
  cwd: string,
  options: Pick<OpenSessionOptions, "resume" | "disableMemory" | "disableHooks"> = {},
  config: Record<string, unknown> | null = {},
) {
  const cli = new ScriptedCodex(config);
  const { logger, entries } = recordingLogger();
  const adapter = createCodexAdapter(
    profile,
    depsStub({ dataDir: cwd, env: {}, logger, spawn: () => cli }),
  );
  const session = await adapter.open({
    cwd,
    model: { model: "gpt-6.2-sol", effort: "low" },
    mode: "plan",
    ...options,
  });
  await session.close();
  const thread = cli.received.find(({ method }) => method.startsWith("thread/"));
  const sent = thread?.params?.config as Record<string, unknown>;
  const fallback = sent.project_doc_fallback_filenames;
  return { method: thread?.method, fallback, sent, entries };
}

describe("a project's rules on Codex", () => {
  it("come from CLAUDE.md in new, resumed and forked threads when there is no AGENTS.md", async () => {
    const root = repository("CLAUDE.md");
    const fallback = ["CLAUDE.md"];

    expect(await open(root)).toMatchObject({ method: "thread/start", fallback });
    expect(await open(join(root, "app"))).toMatchObject({ method: "thread/start", fallback });
    for (const fork of [false, true]) {
      expect(await open(root, { resume: { nativeSessionId: "thread-0", fork } })).toMatchObject({
        method: fork ? "thread/fork" : "thread/resume",
        fallback,
      });
    }
  });

  it("are left to Codex when the project has an AGENTS.md, or no rules at all", async () => {
    for (const files of [
      [],
      ["CLAUDE.md", "AGENTS.md"],
      ["CLAUDE.md", join("app", "AGENTS.override.md")],
    ]) {
      const { fallback } = await open(join(repository(...files), "app"));
      expect(fallback).toBeUndefined();
    }
  });

  it("keep the owner's own fallback files first", async () => {
    const root = repository("CLAUDE.md");
    const own = (names: string[]) => ({ project_doc_fallback_filenames: names });

    expect((await open(root, {}, own(["RULES.md"]))).fallback).toEqual(["RULES.md", "CLAUDE.md"]);
    expect((await open(root, {}, own(["CLAUDE.md", "RULES.md"]))).fallback).toEqual([
      "CLAUDE.md",
      "RULES.md",
    ]);
  });

  it("are left alone when Codex does not say what the owner set", async () => {
    expect((await open(repository("CLAUDE.md"), {}, null)).fallback).toBeUndefined();
  });

  it("are named in the log as Codex reports them", async () => {
    const root = repository("CLAUDE.md");

    expect((await open(root)).entries).toContainEqual({
      level: "info",
      message: "Codex opened a thread",
      fields: { cwd: root, instructionSources: ["C:\\repo\\RULES.md"] },
    });
  });
});

it.each([
  [
    "Codex's own notes",
    { disableMemory: true },
    { "memories.use_memories": false, "memories.generate_memories": false },
  ],
  [
    "hooks, also in a session that is not lean,",
    { disableHooks: true },
    { "features.hooks": false },
  ],
])("turns %s off for new, resumed and forked threads that ask for it", async (_what, ask, off) => {
  const cwd = repository();
  const resume = { nativeSessionId: "thread-0", fork: false };

  expect((await open(cwd)).sent).toEqual({ model_reasoning_effort: "low" });
  for (const options of [{}, { resume }, { resume: { ...resume, fork: true } }]) {
    expect((await open(cwd, { ...options, ...ask })).sent).toMatchObject(off);
  }
});

describe("the hooks of a session that leaves some out", () => {
  const LEAN = { lean: true, keepUserSettings: true };
  const GUARD = "[[hooks.PreToolUse]]\n";
  const OWN = { key: "own", source: "user", eventName: "preToolUse" };
  const THEIRS = { key: "theirs", source: "project", eventName: "preToolUse" };
  const EFFORT = { model_reasoning_effort: "low" };
  const PLUGIN = join("plugins", "cache", "shop", "guard", "1.0.0", "hooks", "hooks.json");

  interface Setup {
    /** What the owner's files hold, by their path in the folder of Codex. */
    owner?: Record<string, string>;
    /** The project's own `.codex/config.toml`. */
    project?: string;
    hooks?: object[] | null;
    leanProfile?: boolean;
  }

  /** Which features Codex was started without, and what the thread was told about hooks. */
  async function start(
    options: Partial<OpenSessionOptions>,
    { owner = {}, project, hooks = [OWN, THEIRS], leanProfile = false }: Setup,
  ) {
    const home = createTempDir("chorus-codex-");
    const cwd = repository();
    const files = Object.entries(owner).map(([name, text]) => [join(home, name), text] as const);
    if (project !== undefined) files.push([join(cwd, ".codex", "config.toml"), project]);
    for (const [path, text] of files) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    const starts: { args: string[]; cli: ScriptedCodex }[] = [];
    const { logger, entries } = recordingLogger();
    const adapter = createCodexAdapter(
      { ...profile, lean: leanProfile },
      depsStub({
        env: { CODEX_HOME: home },
        logger,
        spawn: ({ args }) => {
          const cli = new ScriptedCodex({}, hooks);
          starts.push({ args, cli });
          return cli;
        },
      }),
    );
    const session = await adapter.open({
      cwd,
      model: { model: "gpt-6.2-sol", effort: "low" },
      mode: "plan",
      ...options,
    });
    await session.close();
    const { args = [], cli } = starts.at(-1) ?? {};
    const off = args.filter((_arg, index) => args[index - 1] === "--disable");
    const thread = cli?.received.find(({ method }) => method === "thread/start");
    const config = thread?.params?.["config"];
    return { off, config, warnings: entries.filter(({ level }) => level === "warn") };
  }

  // The owner's exec rules let a command out of the sandbox, and Codex cannot leave them out.
  describe.each<[string, Partial<OpenSessionOptions>, boolean]>([
    ["a council seat", { ...LEAN, keepGuardHooks: true }, false],
    ["a team's worker", LEAN, false],
    ["a light thread", { ...LEAN, keepProjectServers: true }, false],
    ["a lean profile", {}, true],
  ])("%s", (_who, options, leanProfile) => {
    it("keeps them when one can stop a tool, and only then", async () => {
      const off = async (setup: Setup) => (await start(options, { ...setup, leanProfile })).off;

      expect(await off({ owner: { "config.toml": "[[hooks.Stop]]\n" } })).toContain("hooks");
      for (const setup of [{ owner: { "config.toml": GUARD } }, { project: GUARD }]) {
        expect(await off(setup)).not.toContain("hooks");
        expect(await off(setup)).toContain("plugins");
      }
    });

    it("keeps the plugins too when one of them brings it", async () => {
      const { off } = await start(options, { owner: { [PLUGIN]: "PreToolUse" }, leanProfile });

      expect(off).toContain("apps");
      expect(off).not.toContain("hooks");
      expect(off).not.toContain("plugins");
    });
  });

  // Another agent wrote to its folder, and the project's hooks may run a script from there.
  describe.each<[string, Partial<OpenSessionOptions>]>([
    ["a reviewer", { ...LEAN, disableHooks: true }],
    ["a reviewer that is not lean", { disableHooks: true }],
  ])("%s", (_who, options) => {
    it("runs only the owner's hook that can stop a tool", async () => {
      const { off, config } = await start(options, { owner: { "config.toml": GUARD } });

      expect(off).not.toContain("hooks");
      expect(config).toEqual({ ...EFFORT, hooks: { state: { theirs: { enabled: false } } } });
    });

    it("runs none without such a hook of the owner's, whatever the project has", async () => {
      const owner = { "config.toml": "[[hooks.Stop]]\n" };

      expect((await start(options, { owner, project: GUARD })).config).toEqual({
        ...EFFORT,
        "features.hooks": false,
      });
    });

    it("runs none and logs it when Codex does not name them", async () => {
      const owner = { "config.toml": GUARD };
      const { config, warnings } = await start(options, { owner, hooks: null });

      expect(config).toEqual({ ...EFFORT, "features.hooks": false });
      expect(warnings).toMatchObject([
        { message: expect.stringContaining("did not name its hooks") },
      ]);
    });
  });
});
