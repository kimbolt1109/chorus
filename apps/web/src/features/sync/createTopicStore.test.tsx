import { act, cleanup, render, screen } from "@testing-library/react";
import type { ShellEvent, ThreadSnapshot } from "@chorus/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { RpcProvider } from "./RpcProvider";
import { createTopicStores } from "./topicStores";
import { useShell } from "./useShell";

const clients: RpcClient[] = [];
const { shell } = createDemoData(1_800_000_000_000);
const sortedProjects = [...shell.projects].sort((a, b) => a.name.localeCompare(b.name));
const project = shell.projects[0];
const thread = shell.threads[0];
if (!project || !thread) throw new Error("The demo needs a project and a thread");

function setup() {
  const fixture = rpcFixture();
  clients.push(fixture.client);
  fixture.socket().open();
  return { ...fixture, stores: createTopicStores(fixture.client) };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.close());
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("applies shell snapshot and sparse stream events in order", () => {
  const { stores, frame, socket } = setup();
  const snapshots: unknown[] = [];
  const stop = stores.shell.subscribe(() => snapshots.push(stores.shell.getSnapshot()));
  const sub = frame("sub").id;
  socket().receive({ t: "snap", sub, seq: 2, data: shell });
  const upsert = {
    type: "project.upserted",
    project: { ...project, name: "Updated workspace" },
  } satisfies ShellEvent;
  socket().receive({ t: "ev", sub, seq: 8, event: upsert });
  socket().receive({
    t: "ev",
    sub,
    seq: 15,
    event: { type: "project.removed", projectId: project.id },
  });
  socket().receive({ t: "sync", sub, seq: 15 });
  expect(snapshots).toEqual([
    { status: "loading", seq: 2, data: shell },
    {
      status: "loading",
      seq: 8,
      data: expect.objectContaining({ projects: expect.arrayContaining([upsert.project]) }),
    },
    {
      status: "loading",
      seq: 15,
      data: expect.objectContaining({ projects: sortedProjects.slice(1) }),
    },
    {
      status: "live",
      seq: 15,
      data: expect.objectContaining({ projects: sortedProjects.slice(1) }),
    },
  ]);
  stop();
});

it("converges with an uninterrupted store after replay across a reconnect", () => {
  const continuous = setup();
  const resumed = setup();
  for (const fixture of [continuous, resumed]) {
    fixture.stores.shell.subscribe(() => {});
    const sub = fixture.frame("sub").id;
    fixture.socket().receive({ t: "snap", sub, seq: 4, data: shell });
    fixture.socket().receive({ t: "sync", sub, seq: 4 });
    fixture.socket().receive({
      t: "ev",
      sub,
      seq: 9,
      event: { type: "thread.upserted", thread: { ...thread, status: "waiting" } },
    });
  }
  resumed.socket().close(1006);
  expect(resumed.stores.shell.getSnapshot().status).toBe("resyncing");
  vi.advanceTimersByTime(500);
  resumed.socket().open();
  expect(resumed.frame("sub").afterSeq).toBe(9);
  const remove = { type: "thread.removed", threadId: thread.id } satisfies ShellEvent;
  resumed.socket().receive({ t: "ev", sub: resumed.frame("sub").id, seq: 9, event: remove });
  expect(
    resumed.stores.shell.getSnapshot().data?.threads.find(({ id }) => id === thread.id)?.status,
  ).toBe("waiting");
  for (const fixture of [continuous, resumed]) {
    const sub = fixture.frame("sub").id;
    fixture.socket().receive({ t: "ev", sub, seq: 19, event: remove });
    fixture.socket().receive({ t: "sync", sub, seq: 19 });
  }
  expect(resumed.stores.shell.getSnapshot()).toEqual(continuous.stores.shell.getSnapshot());
  expect(resumed.stores.shell.getSnapshot().status).toBe("live");
});

it("shares a single shell subscription across React consumers and releases it after thirty seconds idle", () => {
  const { client, frame, frames, socket } = setup();
  function advanceWithHeartbeat(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms);
      socket().receive({ t: "pong" });
    });
  }
  function Consumer({ label }: { label: string }) {
    const { status, data } = useShell();
    return (
      <p>
        {label} {status} {data?.projects.length}
      </p>
    );
  }
  function Consumers({ count }: { count: number }) {
    return (
      <RpcProvider client={client}>
        {count > 0 && <Consumer label="A" />}
        {count > 1 && <Consumer label="B" />}
      </RpcProvider>
    );
  }
  const view = render(<Consumers count={2} />);
  expect(frames.filter(({ t }) => t === "sub")).toHaveLength(1);
  const sub = frame("sub").id;
  act(() => {
    socket().receive({ t: "snap", sub, seq: 3, data: shell });
    socket().receive({ t: "sync", sub, seq: 3 });
  });
  expect(screen.getByText("A live 3")).toBeTruthy();
  expect(screen.getByText("B live 3")).toBeTruthy();
  view.rerender(<Consumers count={1} />);
  advanceWithHeartbeat(30_000);
  expect(frames.some(({ t }) => t === "unsub")).toBe(false);
  view.rerender(<Consumers count={0} />);
  advanceWithHeartbeat(29_999);
  expect(frames.some(({ t }) => t === "unsub")).toBe(false);
  view.rerender(<Consumers count={1} />);
  expect(frames.filter(({ t }) => t === "sub")).toHaveLength(1);
  expect(screen.getByText("A live 3")).toBeTruthy();
  view.rerender(<Consumers count={0} />);
  advanceWithHeartbeat(30_000);
  expect(frame("unsub").id).toBe(sub);
  view.rerender(<Consumers count={1} />);
  expect(frame("sub").afterSeq).toBeNull();
  expect(screen.getByText("A loading")).toBeTruthy();
});

it("ends the thread store and releases its subscription when the thread is removed", () => {
  const { stores, socket, frame } = setup();
  const store = stores.thread(thread.id);
  store.subscribe(() => {});
  const sub = frame("sub").id;
  const snapshot: ThreadSnapshot = { thread, runs: [], items: [], requests: [], hasOlder: false };
  socket().receive({ t: "snap", sub, seq: 5, data: snapshot });
  socket().receive({ t: "sync", sub, seq: 5 });
  socket().receive({
    t: "ev",
    sub,
    seq: 12,
    event: { type: "thread.removed", threadId: thread.id },
  });
  expect(store.getSnapshot()).toEqual({ status: "ended", seq: 12, data: null });
  expect(frame("unsub").id).toBe(sub);
});

it("reduces team events and keeps the old view until a replacement snapshot follows overflow", () => {
  const { stores, socket, frame } = setup();
  const team = createDemoData().teams[0];
  if (!team) throw new Error("No demo team");
  const store = stores.team(team.run.id);
  store.subscribe(() => {});
  const sub = frame("sub").id;
  socket().receive({ t: "snap", sub, seq: 1, data: team });
  socket().receive({ t: "sync", sub, seq: 1 });
  const next = { ...team.run, status: "integrating" };
  socket().receive({ t: "ev", sub, seq: 7, event: { type: "team.upserted", run: next } });
  expect(store.getSnapshot()).toMatchObject({ status: "live", seq: 7, data: { run: next } });
  socket().receive({ t: "subend", sub, reason: "overflow" });
  expect(store.getSnapshot()).toMatchObject({ status: "resyncing", seq: 7, data: { run: next } });
  socket().receive({ t: "snap", sub: frame("sub").id, seq: 2, data: team });
  socket().receive({ t: "sync", sub: frame("sub").id, seq: 2 });
  expect(store.getSnapshot()).toEqual({ status: "live", seq: 2, data: team });
});
