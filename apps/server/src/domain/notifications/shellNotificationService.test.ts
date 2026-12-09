import type { ShellEvent, ShellSnapshot, TeamRun, Thread } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { ShellNotificationService } from "@/domain/notifications/shellNotificationService.js";
import type { ShellNotification } from "@/domain/notifications/shellNotifications.js";
import type { StreamFrame } from "@/domain/streams/streamHub.js";

import { aTeamRun, aThread } from "@tests/support/entities.js";

interface Rig {
  service: ShellNotificationService;
  notifications: ShellNotification[];
  busy: number[];
  state: { focused: boolean; enabled: boolean };
  snapshot(threads?: Thread[], teamRuns?: TeamRun[]): void;
  event(event: ShellEvent): void;
}

function startRig(initial: { focused?: boolean; enabled?: boolean } = {}): Rig {
  const state = { focused: initial.focused ?? false, enabled: initial.enabled ?? true };
  const notifications: ShellNotification[] = [];
  const busy: number[] = [];
  const service = new ShellNotificationService({
    isWindowFocused: () => state.focused,
    notificationsEnabled: () => state.enabled,
    notify: (notification) => notifications.push(notification),
    busy: (working) => busy.push(working),
  });
  let seq = 0;
  return {
    service,
    notifications,
    busy,
    state,
    snapshot(threads = [], teamRuns = []) {
      const data: ShellSnapshot = { projects: [], threads, teamRuns, providers: [] };
      service.handleFrame({ kind: "snapshot", seq, data });
    },
    event(event) {
      seq += 1;
      service.handleFrame({ kind: "event", seq, event });
    },
  };
}

const thread = (id: string, status: Thread["status"], title = "Fix auth flow"): Thread =>
  aThread({ id, status, title });
const upsert = (value: Thread): ShellEvent => ({ type: "thread.upserted", thread: value });
const gate = (id: string, status: TeamRun["status"], goal = "Ship desktop shell"): ShellEvent => ({
  type: "team.upserted",
  run: aTeamRun({ id, status, goal }),
});

describe("ShellNotificationService notifications", () => {
  // Ported from the watcher test "subscribes to shell, honors focus and preferences".
  it("honors focus and preferences, and does not announce what the snapshot held", () => {
    const rig = startRig();
    rig.snapshot([thread("already-waiting", "waiting")]);
    expect(rig.notifications).toHaveLength(0);

    rig.event(upsert(thread("t-2", "waiting", "Run tests?")));
    expect(rig.notifications).toEqual([
      {
        id: "thread-waiting:t-2:1",
        title: "Uriel — Approval needed",
        body: "Run tests?",
        route: "/t/t-2",
      },
    ]);

    rig.state.focused = true;
    rig.event(gate("r-2", "awaiting_plan_approval"));
    expect(rig.notifications).toHaveLength(1);

    rig.state.focused = false;
    rig.state.enabled = false;
    rig.event(gate("r-3", "awaiting_final_approval"));
    expect(rig.notifications).toHaveLength(1);

    rig.state.enabled = true;
    rig.event(gate("r-4", "awaiting_final_approval", "Ship v2"));
    expect(rig.notifications).toHaveLength(2);
    expect(rig.notifications[1]).toEqual({
      id: "team-awaiting_final_approval:r-4:4",
      title: "Uriel — Team run ready for review",
      body: "Ship v2",
      route: "/team/r-4",
    });
  });

  it("announces a team plan that is ready", () => {
    const rig = startRig();
    rig.snapshot();
    rig.event(gate("run-live", "awaiting_plan_approval", "Review team plan"));
    expect(rig.notifications).toEqual([
      {
        id: "team-awaiting_plan_approval:run-live:1",
        title: "Uriel — Team plan ready",
        body: "Review team plan",
        route: "/team/run-live",
      },
    ]);
  });

  it("never announces an event that happened while the window had focus, even after it blurs", () => {
    const rig = startRig({ focused: true });
    rig.snapshot();
    rig.event(upsert(thread("t-1", "waiting")));
    rig.state.focused = false;
    rig.event(upsert(thread("t-1", "waiting")));
    expect(rig.notifications).toHaveLength(0);
  });

  it("starts with a window that is not focused as the shell says so", () => {
    const rig = startRig({ focused: false });
    rig.snapshot();
    rig.event(upsert(thread("t-1", "waiting")));
    expect(rig.notifications).toHaveLength(1);
  });

  it("announces the same event once, even when it arrives twice", () => {
    const rig = startRig();
    const waiting: StreamFrame = {
      kind: "event",
      seq: 7,
      event: upsert(thread("t-1", "waiting")),
    };
    rig.snapshot([thread("t-1", "running")]);
    rig.service.handleFrame(waiting);
    // The stream reopens from a snapshot that still shows the thread running, then replays seq 7.
    rig.snapshot([thread("t-1", "running")]);
    rig.service.handleFrame(waiting);
    expect(rig.notifications).toHaveLength(1);
  });

  it("announces a thread each time it comes back to waiting", () => {
    const rig = startRig();
    rig.snapshot();
    rig.event(upsert(thread("t-1", "waiting")));
    rig.event(upsert(thread("t-1", "waiting")));
    rig.event(upsert(thread("t-1", "running")));
    rig.event(upsert(thread("t-1", "waiting")));
    expect(rig.notifications.map((notification) => notification.id)).toEqual([
      "thread-waiting:t-1:1",
      "thread-waiting:t-1:4",
    ]);
  });

  it("ignores frames it does not use and data it cannot read", () => {
    const rig = startRig();
    rig.service.handleFrame({ kind: "sync", seq: 3 });
    rig.service.handleFrame({ kind: "end", reason: "error", message: "boom" });
    rig.service.handleFrame({ kind: "snapshot", seq: 3, data: { threads: "nope" } });
    rig.service.handleFrame({ kind: "event", seq: 4, event: { type: "thread.exploded" } });
    rig.service.handleFrame({ kind: "event", seq: 5, event: null });
    expect(rig.notifications).toHaveLength(0);
    expect(rig.busy).toEqual([]);
  });

  it("puts only the title, body and route of a thread or run in a notification", () => {
    const rig = startRig();
    rig.snapshot();
    rig.event(upsert({ ...thread("t-1", "waiting"), nativeSessionId: "native-secret-1" }));
    expect(Object.keys(rig.notifications[0] ?? {}).sort()).toEqual([
      "body",
      "id",
      "route",
      "title",
    ]);
    expect(JSON.stringify(rig.notifications)).not.toContain("native-secret-1");
  });
});

describe("ShellNotificationService busy count", () => {
  it("reports the first reading, even when nothing is working", () => {
    const rig = startRig();
    rig.snapshot();
    expect(rig.busy).toEqual([0]);
  });

  it("reports a count that is already above zero when the stream opens", () => {
    const rig = startRig();
    rig.snapshot([thread("a", "running"), thread("b", "starting"), thread("c", "idle")]);
    expect(rig.busy).toEqual([2]);
  });

  it("reports the count when it changes, and only then", () => {
    const rig = startRig();
    rig.snapshot();
    rig.event(upsert(thread("a", "starting")));
    rig.event(upsert(thread("a", "running")));
    rig.event(upsert(thread("b", "running")));
    rig.event(upsert(thread("a", "waiting")));
    rig.event(upsert(thread("a", "idle")));
    rig.event({ type: "thread.removed", threadId: "b" });
    rig.event({ type: "project.removed", projectId: "p" });
    expect(rig.busy).toEqual([0, 1, 2, 1, 0]);
  });

  it("reports busy even while the window is focused or notifications are off", () => {
    const rig = startRig({ focused: true, enabled: false });
    rig.snapshot();
    rig.event(upsert(thread("a", "running")));
    expect(rig.busy).toEqual([0, 1]);
    expect(rig.notifications).toHaveLength(0);
  });

  it("recounts from a fresh snapshot after the stream reopens", () => {
    const rig = startRig();
    rig.snapshot([thread("a", "running")]);
    rig.snapshot([]);
    expect(rig.busy).toEqual([1, 0]);
  });
});
