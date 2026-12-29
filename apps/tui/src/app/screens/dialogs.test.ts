import { describe, expect, it } from "vitest";

import type { Screen, ScreenHost } from "./types.js";
import { createAutomationStore } from "./automationStore.js";
import { createCouncilsScreen } from "./councils.js";
import { createPlaybookScreen } from "./playbook.js";
import { createSchedulesScreen } from "./schedules.js";
import { createSettingsScreen } from "./settings.js";
import { createTeamsScreen } from "./teams.js";
import { fakeHost, press } from "./testHost.js";
import { createTimersScreen } from "./timers.js";
import { createWorkflowsScreen } from "./workflows.js";

const AT = "2026-12-01T10:00:00.000Z";
const names = ["One", "Two"] as const;
const ids = ["one", "two"] as const;

const teamRuns = ids.map((id, index) => ({
  id,
  goal: names[index],
  status: "running",
  projectId: "p1",
  options: { conductor: { model: "opus-5" }, maxParallel: 2, reviewersPerTask: 1 },
  plan: null,
  feedback: [],
  conductorThreadId: null,
  integrationBranch: null,
  baseBranch: null,
  baseRef: null,
  summary: null,
  failure: null,
  createdAt: AT,
  updatedAt: AT,
}));
const councils = ids.map((id, index) => ({
  id,
  question: names[index],
  format: "council",
  status: "answering",
  seats: [],
  createdAt: AT,
}));
const workflow = (id: string, name: string) => ({
  id,
  name,
  description: "",
  enabled: true,
  steps: [],
  triggers: [],
  concurrencyCap: 1,
  lastRunAt: null,
  nextRunAt: null,
});
const workflowRun = (id: string, workflowName: string) => ({
  id,
  workflowName,
  status: "running",
  stepIndex: 0,
  steps: [],
  stepStates: [],
  triggerKind: "manual",
  subject: null,
  failure: null,
  createdAt: AT,
});
const schedule = (id: string, name: string) => ({
  id,
  name,
  enabled: true,
  schedule: { kind: "daily", time: "09:00" },
  destination: "new_thread",
  projectId: "p1",
  modelRef: { model: "opus-5" },
  mode: "ask",
  prompt: "Look",
  lastRunAt: null,
  nextRunAt: null,
});
const automation = (part: object) => ({
  workflows: [],
  runs: [],
  questions: [],
  schedules: [],
  deliveries: [],
  ...part,
});
const timers = ids.map((id, index) => ({
  id,
  message: names[index],
  state: "scheduled",
  fireAt: AT,
  trigger: { type: "in", delayMs: 60_000 },
  targets: [],
  deliveries: [],
  createdAt: AT,
  error: null,
}));
const provider = (id: string, label: string) => ({
  profile: { id, kind: "claude", label, enabled: true, maxConcurrentSessions: 1 },
  capabilities: { permissionModes: ["ask"] },
  status: null,
  quota: null,
});
const cli = {
  cli: "claude",
  displayName: "Claude Code",
  installed: true,
  version: "1",
  activeSummary: "sign-in",
  auth: { loggedIn: true, accountLabel: null },
  everywhere: { backendId: null },
  externalOverride: null,
  envConflicts: [],
  configPath: "settings.json",
  backends: ids.map((id, index) => ({
    id,
    name: names[index],
    baseUrl: "http://127.0.0.1",
    modelName: "m",
    hasAuthToken: false,
    authTokenMasked: "",
  })),
};
const device = (id: string, name: string) => ({
  id,
  name,
  createdAt: AT,
  lastSeenAt: AT,
  permissions: { filesystemWrite: false },
});
const settings = (part: { clis?: object[]; devices?: object[] }) => ({
  "backends.list": () => ({ clis: part.clis ?? [] }),
  "preferences.get": () => ({ remote: { enabled: false, host: "127.0.0.1", port: 1 } }),
  "devices.list": () => part.devices ?? [],
});
const lesson = (id: string, rule: string) => ({
  lesson: {
    id,
    rule,
    why: "",
    role: "builder",
    projectId: null,
    kinds: [],
    status: "retired",
    decision: null,
  },
  projectName: null,
  trial: {
    used: { passed: 0, total: 0 },
    heldBack: { passed: 0, total: 0 },
    confidence: null,
    reason: "",
  },
});

interface Case {
  readonly what: string;
  readonly key: string;
  readonly method: string;
  readonly params: object;
  create(host: ScreenHost): Screen;
  readonly answers?: Record<string, () => unknown>;
  readonly shell?: object;
  readonly automation?: object;
  /** Rows above the first of the two that can be deleted. */
  readonly above?: number;
}

const cases: readonly Case[] = [
  {
    what: "a team run",
    key: "c",
    method: "teams.cancel",
    params: { runId: "one" },
    create: createTeamsScreen,
    shell: { teamRuns },
  },
  {
    what: "a council",
    key: "c",
    method: "councils.cancel",
    params: { councilId: "one" },
    create: createCouncilsScreen,
    answers: {
      "councils.list": () => ({ councils, nextCursor: null }),
      "councils.get": () => new Promise(() => {}),
    },
  },
  {
    what: "a workflow",
    key: "d",
    method: "workflows.delete",
    params: { workflowId: "one" },
    create: (host) => createWorkflowsScreen(host, createAutomationStore(host)),
    automation: { workflows: ids.map((id, index) => workflow(id, names[index] ?? "")) },
  },
  {
    what: "a workflow run",
    key: "x",
    method: "workflows.cancel",
    params: { runId: "one" },
    create: (host) => createWorkflowsScreen(host, createAutomationStore(host)),
    automation: { runs: ids.map((id, index) => workflowRun(id, names[index] ?? "")) },
  },
  {
    what: "a scheduled task",
    key: "x",
    method: "schedules.delete",
    params: { taskId: "one" },
    create: (host) => createSchedulesScreen(host, createAutomationStore(host)),
    automation: { schedules: ids.map((id, index) => schedule(id, names[index] ?? "")) },
  },
  {
    what: "a timer",
    key: "c",
    method: "timers.cancel",
    params: { id: "one" },
    create: createTimersScreen,
    answers: { "timers.list": () => ({ timers }), "timers.targets": () => ({ targets: [] }) },
  },
  {
    what: "a provider",
    key: "x",
    method: "providers.removeProfile",
    params: { profileId: "one" },
    create: createSettingsScreen,
    answers: settings({}),
    shell: { providers: ids.map((id, index) => provider(id, names[index] ?? "")) },
  },
  {
    what: "a backend",
    key: "x",
    method: "backends.remove",
    params: { id: "one" },
    create: createSettingsScreen,
    answers: settings({ clis: [cli] }),
    above: 1,
  },
  {
    what: "a paired device",
    key: "v",
    method: "devices.revoke",
    params: { deviceId: "one" },
    create: createSettingsScreen,
    answers: settings({ devices: ids.map((id, index) => device(id, names[index] ?? "")) }),
    // The preferences, the maintenance rows and "Pair a device".
    above: 18,
  },
  {
    what: "a lesson",
    key: "d",
    method: "playbook.decide",
    params: { lessonId: "one", action: "delete" },
    create: createPlaybookScreen,
    answers: {
      "playbook.get": () => ({
        mode: "off",
        lessons: ids.map((id, index) => lesson(id, names[index] ?? "")),
        reflections: [],
        latestRunId: null,
        minPerSide: 6,
        maxPerSide: 30,
      }),
    },
    above: 1,
  },
];

describe.each(cases)("before $what is gone for good", (item) => {
  async function open() {
    const fake = fakeHost({
      answers: { ...item.answers, [item.method]: () => ({ ok: true }) },
      state: {
        shell: { projects: [], threads: [], teamRuns: [], providers: [], ...item.shell } as never,
      },
      snapshots: { automation: automation(item.automation ?? {}) },
    });
    const screen = item.create(fake.host);
    await screen.enter();
    const down = () => screen.key({ kind: "move", delta: 1 }, press("j"));
    for (let row = 0; row < (item.above ?? 0); row += 1) await down();
    screen.view(120, 40);
    const type = () => screen.key({ kind: "insert", text: item.key }, press(item.key));
    const sent = () => fake.calls.filter(({ method }) => method === item.method);
    /** Enter, as the workbench hands it to the section. */
    const accept = async () => {
      const { modal } = fake.state();
      if (modal?.kind !== "confirm") throw new Error("No question is open");
      fake.patch({ modal: null });
      await screen.submit?.(modal.command, "");
    };
    return { fake, down, screen, type, sent, accept };
  }

  it("the key only asks, and says what it is about", async () => {
    const { fake, type, sent } = await open();
    await type();
    expect(sent()).toEqual([]);
    const modal = fake.state().modal;
    expect(modal).toMatchObject({ kind: "confirm" });
    expect(modal?.kind === "confirm" && `${modal.title}\n${modal.body}`).toContain("One");
  });

  it("Enter does it to the one that was asked about, wherever the selection is by then", async () => {
    const { type, sent, accept, down, screen } = await open();
    await type();
    await down();
    screen.view(120, 40);
    await accept();
    expect(sent().map(({ params }) => params)).toEqual([item.params]);
  });

  it("the key is about the row that is selected, also before that row was drawn", async () => {
    const { fake, type, down } = await open();
    await down();
    await type();
    const modal = fake.state().modal;
    expect(modal?.kind === "confirm" && `${modal.title}\n${modal.body}`).toContain("Two");
  });

  it("an Enter that came with the key only shows the question again", async () => {
    const { fake, type, sent, accept } = await open();
    fake.clock.step = 100;
    await type();
    await accept();
    expect(sent()).toEqual([]);
    fake.clock.step = 1_000;
    await accept();
    expect(sent()).toHaveLength(1);
  });
});
