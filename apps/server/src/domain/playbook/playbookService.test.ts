import { type Lesson, type PlaybookMode, type ProviderEntry, type TeamTask } from "@chorus/core";
import { describe, expect, it, vi } from "vitest";

import { aProject, aProviderEntry, aTeamRun, aTeamTask } from "@tests/support/entities.js";
import { lessonsReply, scriptedTurns, type ScriptedTurns } from "@tests/support/playbook.js";
import { createStreamRig } from "@tests/support/streams.js";

import { MAX_LESSONS_IN_PROMPT } from "./lessonSelection.js";
import { PlaybookService } from "./playbookService.js";

const RULE = "Read the callers before you change a signature.";

function setup(options: {
  turns?: ScriptedTurns;
  mode?: PlaybookMode;
  entries?: (base: ProviderEntry) => ProviderEntry[];
  task?: Partial<TeamTask>;
}) {
  const base = aProviderEntry();
  const planReady: ProviderEntry = {
    ...base,
    capabilities: { ...base.capabilities, permissionModes: ["plan", "ask"] },
  };
  const entries = options.entries?.(planReady) ?? [planReady];
  const rig = createStreamRig({ providers: () => entries });
  const project = aProject({ id: "project-1", name: "Demo" });
  const ref = { profileId: planReady.profile.id, model: "opus" };
  const template = aTeamRun();
  const run = aTeamRun({
    id: "run-1",
    projectId: project.id,
    status: "awaiting_final_approval",
    options: { ...template.options, conductor: ref },
  });
  const task = aTeamTask({ runId: run.id, id: "alpha", ...options.task });
  rig.unitOfWork.run((tx) => {
    tx.putProject(project);
    tx.putProject(aProject({ id: "project-2", name: "Other" }));
    tx.putTeamRun(run);
    tx.putTeamTask(task);
  });
  const state = { mode: options.mode ?? ("suggest" as PlaybookMode), now: 0, id: 0 };
  const turns = options.turns ?? scriptedTurns(lessonsReply({}));
  const make = () =>
    new PlaybookService({
      store: rig.store,
      providers: { listEntries: () => entries },
      turns,
      mode: () => state.mode,
      clock: () => new Date(Date.UTC(2026, 11, 23, 0, 0, (state.now += 1))).toISOString(),
      newId: () => `id-${(state.id += 1)}`,
    });
  return { rig, run, task, turns, state, make, service: make() };
}

const verdict = (decision: "pass" | "fail", round = 1): TeamTask["verdicts"][number] => ({
  id: `v-${round}`,
  taskId: "alpha",
  round,
  reviewer: { profileId: "codex", model: "gpt" },
  threadId: "th-review",
  independent: true,
  at: "2026-12-23T00:00:00.000Z",
  decision,
  score: decision === "pass" ? 90 : 40,
  summary: "Looked",
  issues: decision === "pass" ? [] : [{ severity: "major", description: "A caller broke." }],
});

const builderDraft = { role: "builder" as const, rule: RULE, why: "It broke.", kinds: [] };
const only = (service: PlaybookService): Lesson => service.snapshot().lessons[0]!.lesson;

describe("PlaybookService learning", () => {
  it("looks at the same evidence once, and again after the user adds feedback", async () => {
    const { rig, run, service, turns } = setup({ task: { verdicts: [verdict("fail")] } });
    service.runSettled(run.id, () => undefined);
    await vi.waitFor(() => expect(service.snapshot().reflections[0]?.status).toBe("done"));
    service.runSettled(run.id, () => undefined);
    expect(turns.requests).toHaveLength(1);

    rig.unitOfWork.run((tx) => tx.putTeamRun({ ...run, feedback: ["The button is missing"] }));
    service.runSettled(run.id, () => undefined);
    await vi.waitFor(() => expect(turns.requests).toHaveLength(2));
    expect(turns.requests[1]!.prompt).toContain("The button is missing");
    await service.shutdown();
  });

  it("does not pay for a clean run, and says so when asked to learn from it", () => {
    const { run, service, turns } = setup({ task: { verdicts: [verdict("pass")] } });
    service.runSettled(run.id, () => undefined);
    expect(turns.requests).toHaveLength(0);
    expect(() => service.reflect(run.id)).toThrow(/passed the first time/);
  });

  it("asks once more when the answer has no block, then gives up with the reason", async () => {
    const turns = scriptedTurns("I found nothing.", "Still nothing.");
    const { run, service } = setup({ turns, task: { verdicts: [verdict("fail")] } });
    service.reflect(run.id);
    await vi.waitFor(() => expect(service.snapshot().reflections[0]?.status).toBe("failed"));
    expect(turns.requests).toHaveLength(2);
    expect(service.snapshot().reflections[0]!.note).toContain("expected format");
  });

  it("does not start a turn on a tool that is at its limit or has no read-only mode", () => {
    const spent = setup({
      task: { verdicts: [verdict("fail")] },
      entries: (base) => [
        {
          ...base,
          quota: {
            profileId: base.profile.id,
            windows: [{ id: "w", label: "Week", usedPercent: 99, resetsAt: null, pool: null }],
            fetchedAt: "2026-12-23T00:00:00.000Z",
          } as unknown as ProviderEntry["quota"],
        },
      ],
    });
    expect(spent.service.reflect(spent.run.id)).toMatchObject({ status: "failed" });
    expect(spent.service.snapshot().reflections[0]!.note).toContain("usage limit");

    const unsafe = setup({
      task: { verdicts: [verdict("fail")] },
      entries: (base) => [
        { ...base, capabilities: { ...base.capabilities, permissionModes: ["ask"] } },
      ],
    });
    unsafe.service.runSettled(unsafe.run.id, () => undefined);
    expect(unsafe.service.snapshot().reflections[0]!.note).toContain("read-only Plan mode");
    expect([...spent.turns.requests, ...unsafe.turns.requests]).toHaveLength(0);
  });

  it("settles a reflection that a restart cut off", async () => {
    const never = scriptedTurns();
    never.runTurn = () => new Promise(() => undefined);
    const { run, service, make } = setup({ turns: never, task: { verdicts: [verdict("fail")] } });
    expect(service.reflect(run.id).status).toBe("running");
    expect(service.reflect(run.id).id).toBe(service.snapshot().reflections[0]!.id);
    const restarted = make();
    restarted.recoverOnStartup();
    expect(restarted.snapshot().reflections[0]).toMatchObject({ status: "failed" });
  });
});

describe("PlaybookService modes", () => {
  const learnBoth = () =>
    scriptedTurns(
      lessonsReply({
        thisProject: builderDraft,
        anyProject: { ...builderDraft, rule: "Handle the empty list before its first item." },
      }),
    );
  const statusByScope = (service: PlaybookService) =>
    Object.fromEntries(
      service
        .snapshot()
        .lessons.map(({ lesson }) => [lesson.projectId ?? "everywhere", lesson.status]),
    );

  it("in automatic mode tries a project's lesson alone but asks about one for every project", async () => {
    const task = { verdicts: [verdict("fail")] };
    const { run, service } = setup({ mode: "auto", turns: learnBoth(), task });
    service.runSettled(run.id, () => undefined);
    await vi.waitFor(() =>
      expect(statusByScope(service)).toEqual({ "project-1": "trial", everywhere: "proposed" }),
    );
  });

  it("in automatic mode leaves a lesson that names a command for the user to start", async () => {
    const draft = { ...builderDraft, rule: "Run pnpm install before you start the task." };
    const turns = scriptedTurns(lessonsReply({ thisProject: draft }));
    const task = { verdicts: [verdict("fail")] };
    const { run, service } = setup({ mode: "auto", turns, task });
    const posts: string[] = [];
    service.runSettled(run.id, (text) => posts.push(text));
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    expect(only(service).status).toBe("proposed");
    expect(posts[0]).toContain("Open Playbook to try it or discard it.");

    service.modeChanged();
    expect(only(service).status).toBe("proposed");
    service.decide({ lessonId: only(service).id, action: "try" });
    expect(only(service).status).toBe("trial");
  });

  it("starts what was waiting when the user turns automatic mode on", async () => {
    const task = { verdicts: [verdict("fail")] };
    const { run, service, state } = setup({ turns: learnBoth(), task });
    service.runSettled(run.id, () => undefined);
    await vi.waitFor(() => expect(service.snapshot().lessons).toHaveLength(2));
    expect(statusByScope(service)).toEqual({ "project-1": "proposed", everywhere: "proposed" });
    state.mode = "auto";
    service.modeChanged();
    expect(statusByScope(service)).toEqual({ "project-1": "trial", everywhere: "proposed" });
  });
});

describe("PlaybookService decisions", () => {
  const save = (service: PlaybookService, rule: string, projectId: string | null = null) =>
    service.save({ role: "builder", projectId, rule });

  it("limits how many lessons are on trial at once where they overlap", () => {
    const { service } = setup({});
    const ids = ["one", "two", "three", "four"].map(
      (word) => save(service, `Rule ${word}`, "project-1").id,
    );
    for (const lessonId of ids.slice(0, 3)) service.decide({ lessonId, action: "try" });
    expect(() => service.decide({ lessonId: ids[3]!, action: "try" })).toThrow(/already on trial/);
    const elsewhere = save(service, "Rule five", "project-2");
    expect(service.decide({ lessonId: elsewhere.id, action: "try" })).toEqual({ ok: true });
  });

  it("refuses to try a planner lesson, which nothing could measure", () => {
    const { service } = setup({});
    const lesson = service.save({ role: "planner", projectId: null, rule: "Plan small tasks" });
    expect(() => service.decide({ lessonId: lesson.id, action: "try" })).toThrow(/one plan/);
  });

  it("forgets results when the wording changes, and keeps them when only the reason does", () => {
    const { run, task, service } = setup({});
    const lesson = save(service, RULE, "project-1");
    service.decide({ lessonId: lesson.id, action: "try" });
    const given = service.forWorker({ run, task, attempt: null });
    const lessons = [{ threadId: "th-1", used: given.used, heldBack: given.heldBack }];
    const reviewed = { ...task, activeThreadId: "th-1", lessons, verdicts: [verdict("pass")] };
    service.taskReviewed(run, reviewed);
    service.taskReviewed(run, reviewed);
    expect(only(service).results).toHaveLength(1);

    const edit = { lessonId: lesson.id, role: "builder" as const, projectId: "project-1" };
    service.save({ ...edit, rule: RULE, why: "Clearer reason" });
    expect(only(service)).toMatchObject({ why: "Clearer reason", status: "trial" });
    expect(only(service).results).toHaveLength(1);
    service.save({ ...edit, rule: "Read every caller before changing anything." });
    expect(only(service)).toMatchObject({ results: [], assigned: 0, status: "trial" });
  });

  it("puts no lesson on trial for a worker that no review will score", () => {
    const { run, task, service } = setup({});
    service.decide({ lessonId: save(service, "Rule on trial", "project-1").id, action: "try" });
    const unreviewed = { ...run, options: { ...run.options, reviewersPerTask: 0 } };
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const given = service.forWorker({ run: unreviewed, task, attempt: null });
      expect(given).toEqual({ rules: [], used: [], heldBack: [] });
    }
    expect(only(service).assigned).toBe(0);
  });

  it("counts a worker that produced nothing usable as a failed first try", () => {
    const { run, task, service } = setup({});
    const lesson = save(service, RULE, "project-1");
    service.decide({ lessonId: lesson.id, action: "try" });
    const lessons = [{ threadId: "th-1", used: [lesson.id], heldBack: [] }];
    service.taskFailed(run, { ...task, lessons }, "th-1");
    service.taskReviewed(run, {
      ...task,
      activeThreadId: "th-1",
      lessons,
      verdicts: [verdict("pass")],
    });
    expect(only(service).results).toEqual([expect.objectContaining({ used: true, passed: false })]);
  });

  it("counts a failed check as a failed first try even when reviewers passed it", () => {
    const { run, task, service } = setup({});
    const lesson = save(service, RULE, "project-1");
    service.decide({ lessonId: lesson.id, action: "try" });
    service.taskReviewed(run, {
      ...task,
      activeThreadId: "th-1",
      lessons: [{ threadId: "th-1", used: [lesson.id], heldBack: [] }],
      verdicts: [verdict("pass")],
      checks: [{ command: "pnpm test", passed: false, tail: "1 failed", round: 1 }],
    });
    expect(only(service).results[0]).toMatchObject({ used: true, passed: false });
  });

  const contest = (lessonId: string) => [
    { threadId: "th-a", used: [lessonId], heldBack: [] },
    { threadId: "th-b", used: [], heldBack: [lessonId] },
  ];

  it("counts a contest winner that fails review against the side on trial", () => {
    const { run, task, service } = setup({});
    const lesson = save(service, RULE, "project-1");
    service.decide({ lessonId: lesson.id, action: "try" });
    const lessons = contest(lesson.id);
    const judged = { ...task, activeThreadId: "th-a", lessons, verdicts: [verdict("fail")] };

    // Two contests, so the coin has named each side once.
    for (const id of ["alpha", "beta"]) {
      service.attemptsJudged(run, { ...judged, id }, "th-a");
    }

    expect(only(service).results.map(({ passed }) => passed)).toEqual([false, false]);
  });

  it("does not score a contest before its winner has been reviewed", () => {
    const { run, task, service } = setup({});
    const lesson = save(service, RULE, "project-1");
    service.decide({ lessonId: lesson.id, action: "try" });
    const judged = { ...task, activeThreadId: "th-a", lessons: contest(lesson.id) };

    service.attemptsJudged(run, judged, "th-a");

    expect(only(service).results).toEqual([]);
  });

  it("gives a worker only matching lessons, the user's own first, and never more than fit", () => {
    const { run, task, service } = setup({});
    for (let index = 0; index < MAX_LESSONS_IN_PROMPT + 3; index += 1) {
      save(service, `Rule number ${index}`);
    }
    save(service, "Only for the other project", "project-2");
    service.save({ role: "builder", projectId: null, rule: "Only for docs", kinds: ["docs"] });
    const { rules } = service.forWorker({ run, task, attempt: null });
    expect(rules).toHaveLength(MAX_LESSONS_IN_PROMPT);
    expect(rules).not.toContain("Only for the other project");
    expect(rules).not.toContain("Only for docs");
  });

  it("keeps a proposed or retired lesson away from every worker, whatever the coin says", async () => {
    const turns = scriptedTurns(lessonsReply({ thisProject: builderDraft }));
    const { run, task, service } = setup({ turns, task: { verdicts: [verdict("fail")] } });
    service.reflect(run.id);
    await vi.waitFor(() => expect(service.snapshot().lessons).toHaveLength(1));
    const reached = () =>
      [null, 0, 1, 2, 3, "proposal" as const].flatMap((attempt) => {
        const { rules, used, heldBack } = service.forWorker({ run, task, attempt });
        return [...rules, ...used, ...heldBack];
      });
    expect(only(service).status).toBe("proposed");
    expect(reached()).toEqual([]);
    service.decide({ lessonId: only(service).id, action: "retire" });
    expect(reached()).toEqual([]);
    service.decide({ lessonId: only(service).id, action: "use" });
    expect(reached()).toHaveLength(6 + 5);
  });

  it("keeps a retried task on its side of a trial and gives it what was adopted since", () => {
    const { run, task, service } = setup({});
    const tried = save(service, "Rule on trial", "project-1");
    service.decide({ lessonId: tried.id, action: "try" });
    const first = service.forWorker({ run, task, attempt: null });
    const lessons = [{ threadId: "th-1", used: first.used, heldBack: first.heldBack }];
    const adopted = save(service, "Rule adopted later", "project-1");

    const retry = service.forWorker({ run, task: { ...task, lessons }, attempt: null });
    expect(retry.used.includes(tried.id)).toBe(first.used.includes(tried.id));
    expect(retry.heldBack).toEqual(first.heldBack);
    expect(retry.rules).toContain("Rule adopted later");
    expect(only(service).id).toBe(adopted.id);
    const [, trial] = service.snapshot().lessons;
    expect(trial!.lesson.assigned).toBe(1);
  });

  it("retires, brings back and deletes a lesson, and names what it cannot find", () => {
    const { service } = setup({});
    const { id: lessonId } = save(service, RULE);
    service.decide({ lessonId, action: "retire" });
    expect(only(service)).toMatchObject({ status: "retired", decision: { by: "user" } });
    service.decide({ lessonId, action: "use" });
    expect(only(service).status).toBe("in_use");
    service.decide({ lessonId, action: "delete" });
    expect(service.snapshot().lessons).toEqual([]);
    expect(() => service.decide({ lessonId, action: "use" })).toThrow(/was not found/);
    expect(() => save(service, RULE, "gone")).toThrow(/project "gone"/);
  });
});
