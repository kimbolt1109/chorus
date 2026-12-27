import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import type { UrielClient } from "@/client/urielClient.js";
import type { TuiConfig } from "@/config.js";
import { createTheme } from "@/ui/theme.js";
import { createWorkbench } from "./workbench.js";

function config(env: NodeJS.ProcessEnv = {}): TuiConfig {
  return {
    serverUrl: "http://127.0.0.1:9",
    sessionToken: null,
    noColor: true,
    env,
    explicitUrl: true,
    autoStart: false,
    serverEntry: null,
  };
}

function fakeClient(calls: string[]): UrielClient {
  return {
    state: "open",
    onStateChange: () => () => {},
    connect: vi.fn(async () => {}),
    close: vi.fn(),
    request: (async (method: string) => {
      calls.push(method);
      if (method === "usage.summary") {
        return {
          range: "7d",
          generatedAt: "2026-12-21T10:00:00.000Z",
          totals: {
            inputTokens: 1,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: 0,
            totalTokens: 2,
            valueUsd: 1,
            sessions: 1,
            activeDays: 1,
            viaChorus: {
              inputTokens: 1,
              outputTokens: 1,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              reasoningTokens: 0,
              totalTokens: 2,
              valueUsd: 1,
            },
          },
          bySource: [],
          byDay: [],
          byModel: [],
          byProject: [],
          unpricedModels: [],
          scan: { running: false, lastFinishedAt: null },
        };
      }
      if (method === "preferences.get")
        return { grokBotEnabled: true, defaultProfileId: null, defaultMode: "ask" };
      throw new Error(`unexpected ${method}`);
    }) as UrielClient["request"],
    subscribe: vi.fn(() => () => {}),
    health: vi.fn(async () => ({ ok: true })),
    listOpenAiModels: vi.fn(async () => []),
    runFuguCompletion: vi.fn(async () => {
      throw new Error("no");
    }),
    uploadAttachment: vi.fn(async () => {
      throw new Error("no");
    }),
  };
}

describe("sections in-process", () => {
  it("opens usage via the switcher and Esc goes back to the conversation", async () => {
    const calls: string[] = [];
    const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
    const stdout = new PassThrough() as unknown as NodeJS.WriteStream;
    (stdout as unknown as { columns: number }).columns = 110;
    (stdout as unknown as { rows: number }).rows = 34;
    const workbench = createWorkbench({
      client: fakeClient(calls),
      config: config(),
      stdin,
      stdout,
      theme: createTheme({ noColor: true }),
    });
    await workbench.actions.start().catch(() => undefined);
    await workbench.handleKey({ name: "g", ctrl: true });
    expect(workbench.state().modal?.kind).toBe("switcher");
    for (let i = 0; i < 8; i++) await workbench.handleKey({ name: "j", sequence: "j" });
    await workbench.handleKey({ name: "return", sequence: "\r" });
    expect(workbench.state().screen).toBe("usage");
    const usageFrame = workbench.render({ width: 110, height: 34 });
    expect(usageFrame.rows.join("\n")).toContain("Usage");

    await workbench.handleKey({ name: "escape" });
    expect(workbench.state().screen).toBe("thread");
    const backFrame = workbench.render({ width: 110, height: 34 });
    expect(backFrame.rows.join("\n")).toContain("Ask anything");

    const result = await workbench.handleKey({ name: "c", ctrl: true });
    expect(result).toBe("quit");
  });
});

/** A workbench with scripted answers and topic snapshots, on the screen a slash command opens. */
async function openSection(
  command: string,
  options: {
    /** An error is a refusal. */
    answers?: Readonly<Record<string, unknown>>;
    snapshots?: Readonly<Record<string, unknown>>;
    env?: NodeJS.ProcessEnv;
  },
) {
  const client = {
    ...fakeClient([]),
    request: async (method: string) => {
      const answer = options.answers?.[method] ?? { defaultProfileId: null, defaultMode: "ask" };
      if (answer instanceof Error) throw answer;
      return answer;
    },
    subscribe: (
      topic: { kind: string },
      handlers: { onSnapshot?: (value: unknown, seq: number) => void },
    ) => {
      const snapshot = options.snapshots?.[topic.kind];
      if (snapshot !== undefined) handlers.onSnapshot?.(snapshot, 1);
      return () => {};
    },
  } as unknown as UrielClient;
  const workbench = createWorkbench({
    client,
    config: config(options.env),
    stdin: new PassThrough() as unknown as NodeJS.ReadStream,
    stdout: new PassThrough() as unknown as NodeJS.WriteStream,
    theme: createTheme({ noColor: true }),
  });
  const type = async (text: string) => {
    for (const char of text) await workbench.handleKey({ name: char, sequence: char });
  };
  const enter = () => workbench.handleKey({ name: "return", sequence: "\r" });
  await workbench.actions.start();
  await type(command);
  await enter();
  return { workbench, type, enter };
}

const project = { id: "p1", name: "ledger", path: "C:/work/ledger" };

describe("editing a project file", () => {
  it("says why the editor did not open", async () => {
    const { workbench, type, enter } = await openSection("/files", {
      env: { EDITOR: "no-such-editor --wait" },
      snapshots: { shell: { projects: [project], threads: [], teamRuns: [], providers: [] } },
      answers: {
        "files.search": [{ path: "a.ts", kind: "file" }],
        "files.read": { text: "x", truncated: false, binary: false, mtimeMs: 1 },
      },
    });
    await type("/");
    await type("a.ts");
    await enter();
    await vi.waitFor(() =>
      expect(workbench.render({ width: 120, height: 30 }).rows.join("\n")).toContain("1 lines"),
    );
    await type("e");
    expect(workbench.state().toast?.kind).toBe("danger");
    expect(workbench.state().toast?.text).toMatch(/no-such-editor/);
  });
});

describe("a pull request comment that the server refuses", () => {
  it("stays in its dialog, with the reason", async () => {
    const { workbench, type, enter } = await openSection("/pr", {
      snapshots: { shell: { projects: [project], threads: [], teamRuns: [], providers: [] } },
      answers: {
        "git.listPullRequests": { available: true, reason: null, items: [{ number: 7 }] },
        "git.commentPullRequest": new Error(
          "GitHub did not take the comment: the pull request is locked and only maintainers may comment on it.",
        ),
      },
    });
    expect(workbench.state().screen).toBe("pullRequests");
    await type("c");
    await type("Looks good");
    await enter();

    const { modal } = workbench.state();
    expect(modal?.kind === "prompt" ? modal.value.text : null).toBe("Looks good");
    const shown = workbench.render({ width: 100, height: 30 }).rows.join(" ");
    expect(shown).toContain("GitHub did not take the comment");
    expect(shown).toContain("maintainers may comment on it.");
  });
});

describe("a failed team run with questions from its workers", () => {
  const question =
    "May the ledger file drop its byte order mark when it is rewritten? I assumed yes because no reader needs it.";
  const task = (index: number) => ({
    id: `t${index}`,
    status: "merged",
    planned: { title: `Task number ${index}` },
    assignee: null,
    checks: [],
    result: {
      summary: "done",
      filesChanged: [],
      checks: [],
      openQuestions: [question, "Should negative amounts be allowed?"],
    },
  });

  async function draw(width: number, height: number, tasks: number, runs: number) {
    const teamRuns = Array.from({ length: runs }, (_, index) => ({
      id: `r${index}`,
      goal: `Add ledger ${index}`,
      status: "failed",
      projectId: "p1",
      options: { conductor: { model: "opus" }, maxParallel: 2, reviewersPerTask: 1 },
      integrationBranch: "uriel/ledger",
      baseBranch: "main",
      baseRef: null,
      createdAt: "2026-12-26T10:00:00Z",
      updatedAt: "2026-12-26T10:00:00Z",
      conductorThreadId: null,
      plan: { summary: "Several tasks" },
      summary: "Ledger added.",
      failure: { message: "Merge conflict in src/ledger.ts" },
      feedback: [],
    }));
    const { workbench } = await openSection("/teams", {
      snapshots: {
        shell: { projects: [project], threads: [], teamRuns, providers: [] },
        team: {
          run: teamRuns[0],
          tasks: Array.from({ length: tasks }, (_, index) => task(index + 1)),
          messages: [],
        },
      },
    });
    workbench.render({ width, height });
    return workbench.render({ width, height }).rows.join("\n");
  }

  it.each([
    [80, 24],
    [120, 30],
    [120, 40],
    [100, 30],
    [160, 45],
  ])("still shows the reason, the summary and every task at %ix%i", async (width, height) => {
    const view = await draw(width, height, 4, 1);
    expect(view).toContain("Summary: Ledger added.");
    expect(view).toContain("Failure: Merge conflict in src/ledger.ts");
    for (const row of ["1. merged", "2. merged", "3. merged", "4. merged"]) {
      expect(view).toContain(row);
    }
    expect(view).toContain("Questions from workers:");
  });

  it("shows what was asked where there is room, and how much was asked everywhere", async () => {
    expect(await draw(120, 30, 4, 1)).toContain("May the ledger file drop its byte order mark");
    const full = await draw(120, 30, 10, 12);
    expect(full).toContain("Questions from workers: 20, in the workers' threads");
    expect(full).toContain("Failure: Merge conflict in src/ledger.ts");
    expect(full).toContain("Tasks (10):");
  });
});
