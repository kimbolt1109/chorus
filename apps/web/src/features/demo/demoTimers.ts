import {
  TimerRpc,
  type ShellSnapshot,
  type Timer,
  type TimerDelivery,
  type TimerDraft,
  type TimerTarget,
} from "@chorus/core";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const THREAD_NOT_CONNECTED = "replay-harness";

interface TimerBook {
  timers: Timer[];
  targets: TimerTarget[];
  nextId: number;
}

// One book per demo socket: the shell snapshot object is created once per socket.
const books = new WeakMap<ShellSnapshot, TimerBook>();

function target(
  overrides: Partial<TimerTarget> & Pick<TimerTarget, "handle" | "kind" | "title">,
): TimerTarget {
  return { project: null, detail: null, connected: true, isCurrent: false, ...overrides };
}

function demoTargets(shell: ShellSnapshot): TimerTarget[] {
  const projectName = (id: string | null) =>
    shell.projects.find((project) => project.id === id)?.name ?? null;
  const threads = shell.threads
    .filter((thread) => !thread.archived)
    .slice(0, 2)
    .map((thread) =>
      target({
        handle: `thread:${thread.id}`,
        kind: "thread",
        title: thread.title,
        project: projectName(thread.projectId),
        detail: thread.worktree?.branch ?? thread.profileId,
        connected: thread.id !== THREAD_NOT_CONNECTED,
      }),
    );
  const teams = shell.teamRuns
    .filter((run) => run.status === "running")
    .map((run) =>
      target({
        handle: `team:${run.id}`,
        kind: "team",
        title: run.goal,
        project: projectName(run.projectId),
        detail: "team chat",
      }),
    );
  return [
    ...threads,
    ...teams,
    target({
      handle: "chorus_terminal:demo-term-1",
      kind: "chorus_terminal",
      title: "Terminal 1",
      project: "chorus",
      detail: "apps/server",
      isCurrent: true,
    }),
    target({
      handle: "orca_terminal:orca-feat-export",
      kind: "orca_terminal",
      title: "feat/export",
      project: "Orca",
      detail: "Claude Code running",
      isCurrent: true,
    }),
    target({
      handle: "orca_terminal:orca-docs-cleanup",
      kind: "orca_terminal",
      title: "docs-cleanup",
      project: "Orca",
      detail: "idle",
      connected: false,
    }),
    target({
      handle: "console:powershell",
      kind: "console",
      title: "PowerShell",
      project: "ledgerline",
      detail: "this console",
    }),
    target({
      handle: "console:windows-terminal",
      kind: "console",
      title: "Windows Terminal",
      project: "harbor-site",
      detail: "wt",
    }),
  ];
}

function limitResetMs(shell: ShellSnapshot, profileId: string, now: number): number | null {
  const entry = shell.providers.find((provider) => provider.profile.id === profileId);
  let reset: number | null = null;
  let busiest = -1;
  for (const window of entry?.quota?.windows ?? []) {
    if (window.usedPercent > busiest && window.resetsAt !== null) {
      busiest = window.usedPercent;
      reset = Date.parse(window.resetsAt);
    }
  }
  return reset !== null && reset > now ? reset : null;
}

function fireTimeOf(draft: TimerDraft, shell: ShellSnapshot, now: number): number | null {
  const trigger = draft.trigger;
  if (trigger.type === "in") return now + trigger.delayMs;
  if (trigger.type === "limit_reset") return limitResetMs(shell, trigger.profileId, now);
  const [hours = 0, minutes = 0] = trigger.time.split(":").map(Number);
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

function deliver(handles: readonly string[], targets: readonly TimerTarget[]): TimerDelivery[] {
  return handles.map((handle) => {
    const found = targets.find((entry) => entry.handle === handle);
    return found?.connected === false || found === undefined
      ? {
          handle,
          status: "failed",
          error: found === undefined ? "The terminal was closed" : "Not connected",
        }
      : { handle, status: "sent", error: null };
  });
}

function stateOf(deliveries: readonly TimerDelivery[]): Timer["state"] {
  const sent = deliveries.filter((entry) => entry.status === "sent").length;
  if (sent === deliveries.length) return "sent";
  return sent === 0 ? "failed" : "partial";
}

function errorOf(deliveries: readonly TimerDelivery[]): string | null {
  return deliveries.find((entry) => entry.status === "failed")?.error ?? null;
}

function seed(shell: ShellSnapshot, now: number): TimerBook {
  const targets = demoTargets(shell);
  const iso = (at: number) => new Date(at).toISOString();
  const clockToday = (hours: number, minutes: number, dayOffset = 0) => {
    const at = new Date(now);
    at.setDate(at.getDate() + dayOffset);
    at.setHours(hours, minutes, 0, 0);
    return at.getTime();
  };
  const reset = limitResetMs(shell, "claude", now) ?? now + 108 * MINUTE;
  const nightly = clockToday(3, 0, 1);
  const timers: Timer[] = [
    {
      id: "demo-timer-1",
      message: "continue",
      targets: ["thread:backpressure"],
      trigger: { type: "limit_reset", profileId: "claude" },
      state: "scheduled",
      fireAt: iso(reset),
      createdAt: iso(reset - 5 * HOUR),
      deliveredAt: null,
      deliveries: [],
      error: null,
    },
    {
      id: "demo-timer-2",
      message: "Which tasks are still waiting on review?",
      targets: ["team:event-stream"],
      trigger: { type: "in", delayMs: 50 * MINUTE },
      state: "scheduled",
      fireAt: iso(now + 25 * MINUTE),
      createdAt: iso(now - 25 * MINUTE),
      deliveredAt: null,
      deliveries: [],
      error: null,
    },
    {
      id: "demo-timer-3",
      message: "run the nightly checks and tell me what broke",
      targets: ["chorus_terminal:demo-term-1", "orca_terminal:orca-feat-export"],
      trigger: { type: "at", time: "03:00" },
      state: "scheduled",
      fireAt: iso(nightly),
      createdAt: iso(now - 150 * MINUTE),
      deliveredAt: null,
      deliveries: [],
      error: null,
    },
    {
      id: "demo-timer-4",
      message: "pull main, then run pnpm test",
      targets: [
        "orca_terminal:orca-feat-export",
        "console:windows-terminal",
        "chorus_terminal:demo-term-closed",
      ],
      trigger: { type: "at", time: "11:58" },
      state: "partial",
      fireAt: iso(now - 40 * MINUTE),
      createdAt: iso(now - 6 * HOUR),
      deliveredAt: iso(now - 40 * MINUTE),
      deliveries: [
        { handle: "orca_terminal:orca-feat-export", status: "sent", error: null },
        { handle: "console:windows-terminal", status: "sent", error: null },
        {
          handle: "chorus_terminal:demo-term-closed",
          status: "failed",
          error: "The terminal was closed",
        },
      ],
      error: "1 of 3 targets did not get it",
    },
    {
      id: "demo-timer-5",
      message: "continue",
      targets: [`thread:${THREAD_NOT_CONNECTED}`],
      trigger: { type: "at", time: "09:30" },
      state: "failed",
      fireAt: iso(now - 3 * HOUR),
      createdAt: iso(now - 9 * HOUR),
      deliveredAt: null,
      deliveries: [
        { handle: `thread:${THREAD_NOT_CONNECTED}`, status: "failed", error: "Not connected" },
      ],
      error: "Not connected",
    },
    {
      id: "demo-timer-6",
      message: "run the nightly checks",
      targets: ["chorus_terminal:demo-term-1", "orca_terminal:orca-feat-export"],
      trigger: { type: "at", time: "03:00" },
      state: "sent",
      fireAt: iso(clockToday(3, 0)),
      createdAt: iso(clockToday(3, 0) - 20 * HOUR),
      deliveredAt: iso(clockToday(3, 0)),
      deliveries: [
        { handle: "chorus_terminal:demo-term-1", status: "sent", error: null },
        { handle: "orca_terminal:orca-feat-export", status: "sent", error: null },
      ],
      error: null,
    },
    {
      id: "demo-timer-7",
      message: "continue",
      targets: ["thread:backpressure"],
      trigger: { type: "limit_reset", profileId: "claude" },
      state: "sent",
      fireAt: iso(clockToday(19, 20, -1)),
      createdAt: iso(clockToday(14, 20, -1)),
      deliveredAt: iso(clockToday(19, 20, -1)),
      deliveries: [{ handle: "thread:backpressure", status: "sent", error: null }],
      error: null,
    },
    {
      id: "demo-timer-8",
      message: "check whether the CI run finished",
      targets: ["console:windows-terminal"],
      trigger: { type: "at", time: "09:00" },
      state: "cancelled",
      fireAt: iso(clockToday(9, 0, -1)),
      createdAt: iso(clockToday(8, 12, -1) - HOUR),
      deliveredAt: null,
      deliveries: [],
      error: null,
    },
    {
      id: "demo-timer-9",
      message: "git pull && pnpm test",
      targets: ["orca_terminal:orca-feat-export"],
      trigger: { type: "at", time: "14:05" },
      state: "sent",
      fireAt: iso(clockToday(14, 5, -3)),
      createdAt: iso(clockToday(14, 5, -3) - HOUR),
      deliveredAt: iso(clockToday(14, 5, -3)),
      deliveries: [{ handle: "orca_terminal:orca-feat-export", status: "sent", error: null }],
      error: null,
    },
  ];
  return { timers, targets, nextId: 10 };
}

function bookOf(shell: ShellSnapshot): TimerBook {
  const existing = books.get(shell);
  if (existing !== undefined) return existing;
  const created = seed(shell, Date.now());
  books.set(shell, created);
  return created;
}

function replace(book: TimerBook, timer: Timer): Timer {
  book.timers = book.timers.map((entry) => (entry.id === timer.id ? timer : entry));
  return timer;
}

/** The demo's answers to the `timers.*` methods; undefined for any other method. */
export function demoTimersCall(
  method: string,
  args: Record<string, unknown>,
  shell: ShellSnapshot,
): unknown | undefined {
  const now = Date.now();
  const book = bookOf(shell);
  const find = (id: unknown) => book.timers.find((timer) => timer.id === id);
  switch (method) {
    case "timers.list":
      return { timers: book.timers };
    case "timers.targets":
      return { targets: book.targets };
    case "timers.create": {
      const draft = TimerRpc["timers.create"][0].parse(args);
      const fireAt = fireTimeOf(draft, shell, now);
      const timer: Timer = {
        id: `demo-timer-${book.nextId++}`,
        message: draft.message,
        targets: draft.targets,
        trigger: draft.trigger,
        state: "scheduled",
        fireAt: fireAt === null ? null : new Date(fireAt).toISOString(),
        createdAt: new Date(now).toISOString(),
        deliveredAt: null,
        deliveries: [],
        error: null,
      };
      book.timers = [...book.timers, timer];
      return timer;
    }
    case "timers.sendNow": {
      const params = TimerRpc["timers.sendNow"][0].parse(args);
      const deliveries = deliver(params.targets, book.targets);
      const state = stateOf(deliveries);
      const timer: Timer = {
        id: `demo-timer-${book.nextId++}`,
        message: params.message,
        targets: params.targets,
        trigger: { type: "in", delayMs: 1_000 },
        state,
        fireAt: new Date(now).toISOString(),
        createdAt: new Date(now).toISOString(),
        deliveredAt: state === "failed" ? null : new Date(now).toISOString(),
        deliveries,
        error: errorOf(deliveries),
      };
      book.timers = [...book.timers, timer];
      return timer;
    }
    case "timers.retry": {
      const stored = find(args.id);
      if (stored === undefined) return undefined;
      // Like the server: only the targets that failed are tried again.
      const failed = stored.deliveries.filter((entry) => entry.status === "failed");
      const fresh = deliver(
        failed.length > 0 ? failed.map((entry) => entry.handle) : stored.targets,
        book.targets,
      );
      const deliveries = stored.targets.map(
        (handle): TimerDelivery =>
          fresh.find((entry) => entry.handle === handle) ??
          stored.deliveries.find((entry) => entry.handle === handle) ?? {
            handle,
            status: "failed",
            error: "Not delivered",
          },
      );
      const state = stateOf(deliveries);
      return replace(book, {
        ...stored,
        state,
        deliveries,
        error: errorOf(deliveries),
        deliveredAt: state === "failed" ? stored.deliveredAt : new Date(now).toISOString(),
      });
    }
    case "timers.cancel": {
      const stored = find(args.id);
      if (stored === undefined) return undefined;
      return stored.state === "scheduled"
        ? replace(book, { ...stored, state: "cancelled" })
        : stored;
    }
    case "timers.cancelAll": {
      const scheduled = book.timers.filter((timer) => timer.state === "scheduled");
      for (const timer of scheduled) replace(book, { ...timer, state: "cancelled" });
      return { cancelled: scheduled.length };
    }
    case "timers.focusTarget":
      return {};
    default:
      return undefined;
  }
}
