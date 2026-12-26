import type { AutomationSnapshot, ShellEvent, ShellSnapshot, Thread } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StreamKey } from "@/domain/persistence/store.js";
import type { StreamFrame, StreamSink } from "@/domain/streams/streamHub.js";
import {
  connectShellNotifications,
  type ShellNotificationLinkOptions,
} from "@/infrastructure/process/shellNotificationLink.js";
import type { ShellOutbound } from "@/infrastructure/process/shellStdio.js";

import { aHumanQuestion, aThread } from "@tests/support/entities.js";
import { recordingLogger, type LogEntry } from "@tests/support/loggers.js";

/** What the link did with one of the streams. */
interface FakeFeed {
  subscribed: Array<{ stream: StreamKey; afterSeq: number | null }>;
  unsubscribed: number;
  /** Delivers a frame to the sink the link last registered. */
  emit(frame: StreamFrame): void;
}

function fakeHub(): {
  shell: FakeFeed;
  automation: FakeFeed;
  hub: ShellNotificationLinkOptions["hub"];
} {
  const sinks = new Map<StreamKey, StreamSink>();
  const fakeFeed = (stream: StreamKey): FakeFeed => ({
    subscribed: [],
    unsubscribed: 0,
    emit(frame) {
      const sink = sinks.get(stream);
      if (sink === undefined) throw new Error("nobody is subscribed");
      sink.send(frame);
    },
  });
  const shell = fakeFeed("shell");
  const automation = fakeFeed("automation");
  return {
    shell,
    automation,
    hub: {
      subscribe(stream, afterSeq, sink) {
        const feed = stream === "shell" ? shell : automation;
        feed.subscribed.push({ stream, afterSeq });
        sinks.set(stream, sink);
        return () => {
          feed.unsubscribed += 1;
        };
      },
    },
  };
}

const NO_AUTOMATION: AutomationSnapshot = {
  workflows: [],
  runs: [],
  questions: [],
  schedules: [],
  deliveries: [],
};
const snapshot = (threads: Thread[] = []): StreamFrame => {
  const data: ShellSnapshot = { projects: [], threads, teamRuns: [], providers: [] };
  return { kind: "snapshot", seq: 0, data };
};
const waiting = (seq: number): StreamFrame => {
  const event: ShellEvent = {
    type: "thread.upserted",
    thread: aThread({ id: "t-1", title: "Approve push", status: "waiting" }),
  };
  return { kind: "event", seq, event };
};

describe("connectShellNotifications", () => {
  let sent: ShellOutbound[];
  let logs: LogEntry[];
  let options: ShellNotificationLinkOptions;
  let feed: FakeFeed;
  let automation: FakeFeed;
  let state: { focused: boolean; enabled: boolean };

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    const fake = fakeHub();
    feed = fake.shell;
    automation = fake.automation;
    state = { focused: false, enabled: true };
    const recorded = recordingLogger();
    logs = recorded.entries;
    options = {
      hub: fake.hub,
      shell: { send: (message) => sent.push(message) },
      isWindowFocused: () => state.focused,
      notificationsEnabled: () => state.enabled,
      logger: recorded.logger,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens the shell stream from a snapshot", () => {
    connectShellNotifications(options);
    expect(feed.subscribed).toEqual([{ stream: "shell", afterSeq: null }]);
  });

  it("sends the busy count first, then a notify and the new count for a thread that waits", () => {
    connectShellNotifications(options);
    feed.emit(snapshot());
    feed.emit(waiting(1));
    expect(sent).toEqual([
      { type: "chorus.busy", working: 0 },
      {
        type: "chorus.notify",
        id: "thread-waiting:t-1:1",
        title: "Uriel — Approval needed",
        body: "Approve push",
        route: "/t/t-1",
      },
      { type: "chorus.busy", working: 1 },
    ]);
  });

  it("sends no notify while the window is focused or notifications are off", () => {
    connectShellNotifications(options);
    feed.emit(snapshot());
    state.focused = true;
    feed.emit(waiting(1));
    expect(sent.filter((message) => message.type === "chorus.notify")).toEqual([]);
  });

  it("keeps listening when the shell cannot be written to", () => {
    options.shell = {
      send: () => {
        throw new Error("write after end");
      },
    };
    connectShellNotifications(options);
    expect(() => feed.emit(snapshot())).not.toThrow();
    expect(logs.map((entry) => entry.message)).toContain("could not tell the desktop shell");
  });

  it("opens the stream again after it ends, from a fresh snapshot", () => {
    connectShellNotifications(options);
    feed.emit({ kind: "end", reason: "error", message: "boom" });
    expect(feed.subscribed).toHaveLength(1);
    expect(feed.unsubscribed).toBe(1);

    vi.advanceTimersByTime(1_000);
    expect(feed.subscribed).toEqual([
      { stream: "shell", afterSeq: null },
      { stream: "shell", afterSeq: null },
    ]);
    expect(logs.some((entry) => entry.level === "warn")).toBe(true);

    feed.emit(snapshot([aThread({ id: "t-9", status: "running" })]));
    expect(sent).toEqual([{ type: "chorus.busy", working: 1 }]);
  });

  it("opens the stream only once for a burst of end frames", () => {
    connectShellNotifications(options);
    feed.emit({ kind: "end", reason: "overflow" });
    feed.emit({ kind: "end", reason: "overflow" });
    vi.advanceTimersByTime(5_000);
    expect(feed.subscribed).toHaveLength(2);
  });

  it("stops listening and sending once closed", () => {
    const link = connectShellNotifications(options);
    feed.emit({ kind: "end", reason: "error" });
    link.close();
    vi.advanceTimersByTime(5_000);
    expect(feed.subscribed).toHaveLength(1);

    const second = connectShellNotifications(options);
    feed.emit(snapshot());
    second.close();
    feed.emit(waiting(1));
    expect(sent).toEqual([{ type: "chorus.busy", working: 0 }]);
    expect(feed.unsubscribed).toBeGreaterThanOrEqual(2);
  });

  it("tells the shell about a workflow question from the automation stream", () => {
    const link = connectShellNotifications(options);
    expect(automation.subscribed).toEqual([{ stream: "automation", afterSeq: null }]);
    automation.emit({ kind: "snapshot", seq: 0, data: NO_AUTOMATION });

    const question = aHumanQuestion({ id: "q", workflowName: "Release", title: "Ship it?" });
    automation.emit({ kind: "event", seq: 1, event: { type: "question.upserted", question } });

    expect(sent).toEqual([
      {
        type: "chorus.notify",
        id: "workflow-question:q",
        title: "Uriel — Approval needed",
        body: "Release: Ship it?",
        route: "/workflows",
      },
    ]);
    link.close();
    expect(automation.unsubscribed).toBe(1);
  });

  it("waits longer each time a stream fails to open, and starts over once it opened", () => {
    connectShellNotifications(options);
    const failAfter = (ms: number): number => {
      automation.emit({ kind: "end", reason: "error" });
      vi.advanceTimersByTime(ms);
      return automation.subscribed.length;
    };

    expect(failAfter(1_000)).toBe(2);
    expect(failAfter(1_000)).toBe(2);
    vi.advanceTimersByTime(1_000);
    expect(automation.subscribed).toHaveLength(3);

    automation.emit({ kind: "snapshot", seq: 0, data: NO_AUTOMATION });
    expect(failAfter(1_000)).toBe(4);
    expect(feed.subscribed).toHaveLength(1);
  });
});
