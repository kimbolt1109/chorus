import type { Lesson, LessonView, PlaybookSnapshot } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { stripAnsi, visibleWidth } from "@/ui/ansi.js";
import { createPlaybookScreen } from "./playbook.js";
import { fakeHost, press } from "./testHost.js";

const AT = "2026-12-23T00:00:00.000Z";

function view(
  id: string,
  lesson: Partial<Lesson>,
  trial: Partial<LessonView["trial"]> = {},
): LessonView {
  return {
    lesson: {
      id,
      role: "builder",
      projectId: "p1",
      kinds: [],
      rule: `Rule ${id}`,
      why: "Two tasks were sent back.",
      origin: "run",
      sourceRunId: "run-1",
      status: "proposed",
      assigned: 0,
      results: [],
      decision: null,
      createdAt: AT,
      updatedAt: AT,
      ...lesson,
    },
    projectName: lesson.projectId === null ? null : "Trim",
    trial: {
      used: { passed: 0, total: 0 },
      heldBack: { passed: 0, total: 0 },
      confidence: null,
      reason: "Too early to tell: 0 of 0 with it, 0 of 0 without",
      ...trial,
    },
  };
}

function snapshot(overrides: Partial<PlaybookSnapshot> = {}): PlaybookSnapshot {
  return {
    mode: "suggest",
    lessons: [
      view("new", { rule: "Read every caller before you change what a function returns." }),
      view(
        "tried",
        { status: "trial" },
        {
          used: { passed: 5, total: 6 },
          heldBack: { passed: 1, total: 3 },
          confidence: 0.9,
          reason: "Too early to tell: 5 of 6 with it, 1 of 3 without",
        },
      ),
      view("plan", { role: "planner", projectId: null }),
    ],
    reflections: [],
    latestRunId: "run-9",
    minPerSide: 6,
    maxPerSide: 30,
    ...overrides,
  };
}

async function open(data = snapshot(), answers: Record<string, (params: unknown) => unknown> = {}) {
  const fake = fakeHost({
    answers: {
      "playbook.get": () => data,
      "playbook.decide": () => ({ ok: true }),
      "playbook.save": () => data.lessons[0]!.lesson,
      "preferences.update": () => ({}),
      ...answers,
    },
  });
  const screen = createPlaybookScreen(fake.host);
  await screen.enter();
  const type = (letter: string) => screen.key({ kind: "insert", text: letter }, press(letter));
  const down = () => screen.key({ kind: "move", delta: 1 }, press("j"));
  const text = (width = 130, height = 34) => screen.view(width, height).map(stripAnsi).join("\n");
  return { fake, screen, type, down, text };
}

describe("playbook screen", () => {
  it("groups lessons by what they need and says how far a trial is", async () => {
    const { text } = await open();
    const shown = text();
    expect(shown.indexOf("Waiting for you")).toBeLessThan(shown.indexOf("On trial"));
    // Six results count on one side and three on the other, out of six each.
    expect(shown).toContain("9 of 12");
    expect(shown).toContain("Suggest, and ask me first");
  });

  it("shows both sides of a trial and when it decides", async () => {
    const { text, down } = await open();
    for (let step = 0; step < 3; step += 1) await down();
    const shown = text();
    expect(shown).toContain("With     ██████████░░ 5 of 6");
    expect(shown).toContain("Without  ████░░░░░░░░ 1 of 3");
    expect(shown).toContain("90% sure it helps");
  });

  it("wraps a long lesson instead of cutting it, in a wide and a narrow terminal", async () => {
    const rule =
      "Read every caller before you change what a function returns, and update them all in one task.";
    const { text, down } = await open(snapshot({ lessons: [view("long", { rule })] }));
    await down();
    for (const width of [70, 100, 160]) {
      const words = text(width, 40).replace(/[│\s]+/g, " ");
      expect(words).toContain("update them all in one task.");
      expect(
        text(width, 40)
          .split("\n")
          .every((line) => visibleWidth(line) === width),
      ).toBe(true);
    }
  });

  it("tries, uses and retires the selected lesson", async () => {
    const { fake, type, down } = await open();
    await type("t");
    expect(fake.toasts.at(-1)).toEqual({ kind: "info", text: "Select a lesson first." });
    await down();
    for (const letter of ["t", "u", "x"]) await type(letter);
    const actions = fake.calls
      .filter(({ method }) => method === "playbook.decide")
      .map(({ params }) => params);
    expect(actions).toEqual([
      { lessonId: "new", action: "try" },
      { lessonId: "new", action: "use" },
      { lessonId: "new", action: "retire" },
    ]);
  });

  it("deletes only what was retired first", async () => {
    const { fake, type, down } = await open();
    await down();
    await type("d");
    expect(fake.calls.some(({ method }) => method === "playbook.decide")).toBe(false);
    expect(fake.toasts.at(-1)?.text).toContain("Retire the lesson first");
  });

  it("does not offer a trial for a planner lesson", async () => {
    const { text, down } = await open(snapshot({ lessons: [view("p", { role: "planner" })] }));
    await down();
    expect(text()).not.toContain("t try it");
    expect(text()).toContain("u use it now");
  });

  it("shows the server's reason when it refuses", async () => {
    const { fake, type, down } = await open(snapshot(), {
      "playbook.decide": () => {
        throw new Error("3 lessons are already on trial here.");
      },
    });
    await down();
    await type("t");
    expect(fake.toasts.at(-1)).toEqual({
      kind: "danger",
      text: "3 lessons are already on trial here.",
    });
  });

  it("cycles the mode and learns from the last run", async () => {
    const { fake, type } = await open(snapshot(), { "playbook.reflect": () => ({}) });
    await type("m");
    expect(fake.calls).toContainEqual({
      method: "preferences.update",
      params: { patch: { playbookMode: "auto" } },
    });
    await type("l");
    expect(fake.calls).toContainEqual({ method: "playbook.reflect", params: { runId: "run-9" } });
  });

  it("shows the mode as it is now before it changes one that was changed elsewhere", async () => {
    let data = snapshot();
    const { fake, type, text } = await open(data, { "playbook.get": () => data });
    data = { ...data, mode: "off" };
    await type("m");
    const updates = () => fake.calls.filter(({ method }) => method === "preferences.update");
    expect(updates()).toEqual([]);
    expect(text()).toContain("Off. Agents get no lessons");
    expect(fake.toasts.at(-1)).toEqual({
      kind: "info",
      text: "Playbook is now: off. Press again to change it.",
    });
    await type("m");
    expect(updates()).toMatchObject([{ params: { patch: { playbookMode: "suggest" } } }]);
  });

  it("saves an edited lesson with its id, and asks for a project before a project lesson", async () => {
    const { fake, screen, type, down } = await open();
    await down();
    await type("e");
    expect(fake.forms.at(-1)?.title).toBe("Edit the lesson");
    const values = { rule: "Better words here", why: "", role: "builder", where: "this project" };
    await screen.submit?.("save", "", values);
    expect(fake.calls).toContainEqual({
      method: "playbook.save",
      params: {
        lessonId: "new",
        kinds: [],
        rule: "Better words here",
        why: "",
        role: "builder",
        projectId: "p1",
      },
    });

    await type("n");
    await screen.submit?.("save", "", values);
    expect(fake.toasts.at(-1)?.text).toContain("choose every project");
    await screen.submit?.("save", "", { ...values, where: "every project" });
    expect(fake.calls.filter(({ method }) => method === "playbook.save")).toHaveLength(2);
  });
});
