import { describe, expect, it } from "vitest";

import { openWorkbench } from "@/app/workbench.fixtures.js";
import { createAutomationStore } from "./automationStore.js";
import { createCouncilsScreen } from "./councils.js";
import { createLayersScreen } from "./layers.js";
import { createPlaybookScreen } from "./playbook.js";
import { createSchedulesScreen } from "./schedules.js";
import { createSettingsScreen } from "./settings.js";
import { createTeamsScreen } from "./teams.js";
import { fakeHost, press } from "./testHost.js";
import { createTimersScreen } from "./timers.js";
import { createUsageScreen } from "./usage.js";
import { createWorkflowsScreen } from "./workflows.js";
import { createFilesScreen, createPullRequestsScreen } from "./workspace.js";

const schedule = (id: string, enabled = true) => ({
  id,
  name: `Brief ${id}`,
  enabled,
  schedule: { kind: "daily", time: "09:00" },
  destination: "new_thread",
  projectId: "p1",
  modelRef: { model: "opus-5" },
  mode: "ask",
  prompt: "Look",
  lastRunAt: null,
  nextRunAt: null,
});

const run = {
  id: "w1",
  workflowName: "Release",
  status: "paused",
  stepIndex: 0,
  steps: [],
  stepStates: [],
  triggerKind: "manual",
  subject: null,
  failure: null,
  createdAt: "2026-12-01T10:00:00.000Z",
};

const automation = (part: object) => ({
  workflows: [],
  runs: [],
  questions: [],
  schedules: [],
  deliveries: [],
  ...part,
});

async function open(section: string) {
  const app = await openWorkbench();
  await app.type(section);
  await app.press("return");
  app.screen();
  return app;
}

describe("scheduled tasks and workflows", () => {
  it("appear when they arrive after the section was opened", async () => {
    const app = await open("/schedules");
    expect(app.screen()).toContain("Loading");
    app.push("automation", automation({ schedules: [schedule("one")] }));
    expect(app.screen()).toContain("Brief one");
    expect(app.screen()).not.toContain("Loading");
    await app.type("r");
    expect(app.sent("schedules.runNow")).toEqual([{ taskId: "one" }]);

    const other = await open("/workflows");
    other.push("automation", automation({ runs: [run] }));
    expect(other.screen()).toContain("Release");
  });

  it("change and go as the server says so", async () => {
    const app = await open("/schedules");
    app.push("automation", automation({ schedules: [schedule("one"), schedule("two")] }));
    app.event("automation", { type: "schedule.upserted", schedule: schedule("one", false) });
    expect(app.screen()).toContain("Enabled no");
    await app.type("t");
    expect(app.sent("schedules.save")).toMatchObject([{ task: { id: "one", enabled: true } }]);
    app.event("automation", { type: "schedule.removed", taskId: "one" });
    expect(app.screen()).not.toContain("Brief one");
    expect(app.screen()).toContain("Brief two");
  });
});

describe("the key hints of the sections", () => {
  const { host } = fakeHost({ answers: {} });
  const store = createAutomationStore(host);
  it.each([
    createTeamsScreen(host),
    createCouncilsScreen(host),
    createLayersScreen(host),
    createPlaybookScreen(host),
    createWorkflowsScreen(host, store),
    createSchedulesScreen(host, store),
    createTimersScreen(host),
    createUsageScreen(host),
    createSettingsScreen(host),
    createFilesScreen(host),
    createPullRequestsScreen(host),
  ])("promise one thing for each key: $title", ({ help }) => {
    const keys = help.split(" · ").map((hint) => hint.split(" ")[0]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("name the key that resumes a workflow run", async () => {
    const app = await open("/workflows");
    app.push("automation", automation({ runs: [run] }));
    expect(app.screen()).toContain("u resume · x cancel");
  });
});

describe("a section that could not be loaded", () => {
  it("is loaded again with r, also where r does something to a row", async () => {
    let isDown = true;
    const fake = fakeHost({
      answers: {
        "timers.list": () => {
          if (isDown) throw new Error("Not connected");
          return { timers: [] };
        },
        "timers.targets": () => ({ targets: [] }),
      },
    });
    const screen = createTimersScreen(fake.host);
    await screen.enter();
    expect(screen.view(120, 20).join("\n")).toContain("Not connected");
    isDown = false;
    await screen.key({ kind: "insert", text: "r" }, press("r"));
    expect(screen.view(120, 20).join("\n")).toContain("No timers yet.");
  });
});
