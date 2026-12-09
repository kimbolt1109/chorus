import type { ShellSnapshot, TeamRun, Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  buildNotificationForShellEvent,
  countWorkingAgents,
  createStatusLedger,
  seedStatusLedger,
  type ShellStatusLedger,
} from "@/domain/notifications/shellNotifications.js";

import { aTeamRun, aThread } from "@tests/support/entities.js";

function thread(id: string, status: Thread["status"], overrides: Partial<Thread> = {}): Thread {
  return aThread({ id, status, title: "Fix auth flow", ...overrides });
}

function run(id: string, status: TeamRun["status"], goal = "Ship desktop shell"): TeamRun {
  return aTeamRun({ id, status, goal });
}

function snapshot(threads: Thread[] = [], teamRuns: TeamRun[] = []): ShellSnapshot {
  return { projects: [], threads, teamRuns, providers: [] };
}

describe("buildNotificationForShellEvent", () => {
  // Ported from apps/desktop/src/notificationWatcher.test.ts, "notifies only on transitions into
  // waiting or team approval gates".
  it("notifies only on transitions into waiting or team approval gates", () => {
    const ledger = createStatusLedger();
    const notify = (event: Parameters<typeof buildNotificationForShellEvent>[0], seq: number) =>
      buildNotificationForShellEvent(event, seq, ledger);

    expect(notify({ type: "thread.upserted", thread: thread("t-1", "running") }, 1)).toBeNull();
    expect(
      notify(
        { type: "thread.upserted", thread: thread("t-1", "waiting", { title: "Approve push" }) },
        2,
      ),
    ).toEqual({
      id: "thread-waiting:t-1:2",
      title: "Uriel — Approval needed",
      body: "Approve push",
      route: "/t/t-1",
    });
    expect(
      notify(
        { type: "thread.upserted", thread: thread("t-1", "waiting", { title: "Approve push" }) },
        3,
      ),
    ).toBeNull();
    expect(
      notify({ type: "team.upserted", run: run("run-1", "awaiting_plan_approval") }, 4),
    ).toEqual({
      id: "team-awaiting_plan_approval:run-1:4",
      title: "Uriel — Team plan ready",
      body: "Ship desktop shell",
      route: "/team/run-1",
    });
    expect(
      notify({ type: "team.upserted", run: run("run-1", "awaiting_final_approval") }, 5),
    ).toEqual({
      id: "team-awaiting_final_approval:run-1:5",
      title: "Uriel — Team run ready for review",
      body: "Ship desktop shell",
      route: "/team/run-1",
    });
  });

  it("does not notify again while a team run stays in the same gate", () => {
    const ledger = createStatusLedger();
    const upsert = (seq: number) =>
      buildNotificationForShellEvent(
        { type: "team.upserted", run: run("run-1", "awaiting_plan_approval") },
        seq,
        ledger,
      );
    expect(upsert(1)).not.toBeNull();
    expect(upsert(2)).toBeNull();
  });

  it("notifies again when a thread returns to waiting after it left it", () => {
    const ledger = createStatusLedger();
    const upsert = (status: Thread["status"], seq: number) =>
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread("t-1", status) },
        seq,
        ledger,
      );
    expect(upsert("waiting", 1)?.id).toBe("thread-waiting:t-1:1");
    expect(upsert("running", 2)).toBeNull();
    expect(upsert("waiting", 3)?.id).toBe("thread-waiting:t-1:3");
  });

  it("notifies for a new thread that is waiting from its first event", () => {
    const ledger = createStatusLedger();
    expect(
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread("fresh", "waiting") },
        1,
        ledger,
      ),
    ).toMatchObject({ route: "/t/fresh" });
  });

  it("says the thread waits for input when its title is blank", () => {
    const ledger = createStatusLedger();
    expect(
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread("t-1", "waiting", { title: "   " }) },
        1,
        ledger,
      ),
    ).toMatchObject({ body: "A thread is waiting for your input." });
  });

  it("trims the thread title and the team goal", () => {
    const ledger = createStatusLedger();
    expect(
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread("t-1", "waiting", { title: "  Run tests?  " }) },
        1,
        ledger,
      ),
    ).toMatchObject({ body: "Run tests?" });
    expect(
      buildNotificationForShellEvent(
        { type: "team.upserted", run: run("r-1", "awaiting_plan_approval", "  Review plan \n") },
        2,
        ledger,
      ),
    ).toMatchObject({ body: "Review plan" });
  });

  it("escapes ids in routes", () => {
    const ledger = createStatusLedger();
    expect(
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread("a/b c", "waiting") },
        1,
        ledger,
      )?.route,
    ).toBe("/t/a%2Fb%20c");
    expect(
      buildNotificationForShellEvent(
        { type: "team.upserted", run: run("r#1", "awaiting_final_approval") },
        2,
        ledger,
      )?.route,
    ).toBe("/team/r%231");
  });

  it("stays quiet for statuses that need nothing from the owner", () => {
    const ledger = createStatusLedger();
    const statuses: Thread["status"][] = ["idle", "starting", "running", "stopped", "error"];
    for (const [index, status] of statuses.entries()) {
      expect(
        buildNotificationForShellEvent(
          { type: "thread.upserted", thread: thread(`t-${index}`, status) },
          index,
          ledger,
        ),
      ).toBeNull();
    }
    const teamStatuses: TeamRun["status"][] = [
      "planning",
      "running",
      "integrating",
      "completed",
      "failed",
      "cancelled",
    ];
    for (const [index, status] of teamStatuses.entries()) {
      expect(
        buildNotificationForShellEvent(
          { type: "team.upserted", run: run(`r-${index}`, status) },
          index,
          ledger,
        ),
      ).toBeNull();
    }
  });

  it("tells the owner when a solo thread's turn ends on its own (spec 12.3 item 7)", () => {
    const ledger = createStatusLedger();
    const upsert = (id: string, status: Thread["status"], seq: number, overrides = {}) =>
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread(id, status, overrides) },
        seq,
        ledger,
      );

    upsert("t-1", "running", 1);
    expect(upsert("t-1", "idle", 2)).toEqual({
      id: "thread-idle:t-1:2",
      title: "Uriel — Thread finished",
      body: "Fix auth flow",
      route: "/t/t-1",
    });
    expect(upsert("t-1", "idle", 3)).toBeNull();

    upsert("t-2", "waiting", 4);
    expect(upsert("t-2", "error", 5)).toEqual({
      id: "thread-error:t-2:5",
      title: "Uriel — Thread stopped with an error",
      body: "Fix auth flow",
      route: "/t/t-2",
    });
  });

  it("stays quiet when the owner stopped the turn, for team members and for archived threads", () => {
    const ledger = createStatusLedger();
    const upsert = (id: string, status: Thread["status"], seq: number, overrides = {}) =>
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread(id, status, overrides) },
        seq,
        ledger,
      );

    upsert("t-1", "running", 1);
    expect(upsert("t-1", "stopped", 2)).toBeNull();

    const team = { runId: "run-1", taskId: "task-1", role: "worker" } as const;
    upsert("t-2", "running", 3, { team });
    expect(upsert("t-2", "idle", 4, { team })).toBeNull();

    upsert("t-3", "running", 5);
    expect(upsert("t-3", "idle", 6, { archived: true })).toBeNull();
  });

  it("forgets a removed thread or run, so one that comes back notifies afresh", () => {
    const ledger = createStatusLedger();
    const waiting = { type: "thread.upserted", thread: thread("t-1", "waiting") } as const;
    const gate = { type: "team.upserted", run: run("r-1", "awaiting_plan_approval") } as const;
    expect(buildNotificationForShellEvent(waiting, 1, ledger)).not.toBeNull();
    expect(buildNotificationForShellEvent(gate, 2, ledger)).not.toBeNull();
    expect(
      buildNotificationForShellEvent({ type: "thread.removed", threadId: "t-1" }, 3, ledger),
    ).toBeNull();
    expect(
      buildNotificationForShellEvent({ type: "team.removed", runId: "r-1" }, 4, ledger),
    ).toBeNull();
    expect(buildNotificationForShellEvent(waiting, 5, ledger)).not.toBeNull();
    expect(buildNotificationForShellEvent(gate, 6, ledger)).not.toBeNull();
  });

  it("ignores events about projects and providers", () => {
    const ledger = createStatusLedger();
    expect(
      buildNotificationForShellEvent({ type: "project.removed", projectId: "p" }, 1, ledger),
    ).toBeNull();
    expect(
      buildNotificationForShellEvent({ type: "provider.removed", profileId: "claude" }, 2, ledger),
    ).toBeNull();
  });
});

describe("seedStatusLedger", () => {
  // Ported from the watcher test: a thread already waiting in the opening snapshot is not news.
  it("does not announce what was already waiting when the stream opened", () => {
    const ledger = createStatusLedger();
    seedStatusLedger(ledger, snapshot([thread("already-waiting", "waiting")]));
    expect(
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread("already-waiting", "waiting") },
        1,
        ledger,
      ),
    ).toBeNull();
  });

  it("does not announce a team run already at a gate in the snapshot", () => {
    const ledger = createStatusLedger();
    seedStatusLedger(ledger, snapshot([], [run("r-1", "awaiting_final_approval")]));
    expect(
      buildNotificationForShellEvent(
        { type: "team.upserted", run: run("r-1", "awaiting_final_approval") },
        1,
        ledger,
      ),
    ).toBeNull();
  });

  it("replaces what the ledger knew before", () => {
    const ledger = createStatusLedger();
    seedStatusLedger(ledger, snapshot([thread("t-1", "waiting")], [run("r-1", "running")]));
    seedStatusLedger(ledger, snapshot([thread("t-1", "idle")]));
    expect(ledger.teams.size).toBe(0);
    expect(
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread("t-1", "waiting") },
        1,
        ledger,
      ),
    ).not.toBeNull();
  });
});

describe("countWorkingAgents", () => {
  function counted(ledger: ShellStatusLedger): number {
    return countWorkingAgents(ledger);
  }

  it("counts threads that are starting, running or waiting", () => {
    const ledger = createStatusLedger();
    seedStatusLedger(
      ledger,
      snapshot([
        thread("a", "starting"),
        thread("b", "running"),
        thread("c", "waiting"),
        thread("d", "idle"),
        thread("e", "stopped"),
        thread("f", "error"),
      ]),
    );
    expect(counted(ledger)).toBe(3);
  });

  it("counts team members, which are threads of their own, once each", () => {
    const ledger = createStatusLedger();
    const member = (id: string, role: "conductor" | "worker" | "reviewer") =>
      thread(id, "running", { team: { runId: "r-1", taskId: null, role } });
    seedStatusLedger(
      ledger,
      snapshot(
        [member("m-1", "conductor"), member("m-2", "worker"), member("m-3", "reviewer")],
        [run("r-1", "running")],
      ),
    );
    expect(counted(ledger)).toBe(3);
  });

  it("leaves archived threads out", () => {
    const ledger = createStatusLedger();
    seedStatusLedger(ledger, snapshot([thread("a", "running", { archived: true })]));
    expect(counted(ledger)).toBe(0);
    buildNotificationForShellEvent(
      { type: "thread.upserted", thread: thread("b", "running") },
      1,
      ledger,
    );
    expect(counted(ledger)).toBe(1);
    buildNotificationForShellEvent(
      { type: "thread.upserted", thread: thread("b", "running", { archived: true }) },
      2,
      ledger,
    );
    expect(counted(ledger)).toBe(0);
  });

  it("follows threads as they start, wait, finish and are removed", () => {
    const ledger = createStatusLedger();
    const upsert = (status: Thread["status"], seq: number): number => {
      buildNotificationForShellEvent(
        { type: "thread.upserted", thread: thread("t-1", status) },
        seq,
        ledger,
      );
      return counted(ledger);
    };
    expect(upsert("starting", 1)).toBe(1);
    expect(upsert("running", 2)).toBe(1);
    expect(upsert("waiting", 3)).toBe(1);
    expect(upsert("idle", 4)).toBe(0);
    expect(upsert("running", 5)).toBe(1);
    buildNotificationForShellEvent({ type: "thread.removed", threadId: "t-1" }, 6, ledger);
    expect(counted(ledger)).toBe(0);
  });

  it("counts a snoozed thread whose turn is still in flight", () => {
    const ledger = createStatusLedger();
    seedStatusLedger(
      ledger,
      snapshot([thread("t-1", "running", { lifecycle: "snoozed", snoozedUntil: null })]),
    );
    expect(counted(ledger)).toBe(1);
  });
});
