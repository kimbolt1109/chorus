import { PassThrough } from "node:stream";

import type {
  Attachment,
  Project,
  ProviderEntry,
  RequestState,
  ShellSnapshot,
  Thread,
  ThreadSnapshot,
  Topic,
} from "@chorus/core";

import type { TopicSubscriptionHandlers, UrielClient } from "@/client/urielClient.js";
import { stripAnsi } from "@/ui/ansi.js";
import { createTheme } from "@/ui/theme.js";
import type { KeyStroke } from "./keymap.js";
import { createWorkbench, type Workbench } from "./workbench.js";

const AT = "2026-12-01T10:00:00.000Z";

export function projectNamed(id: string): Project {
  return {
    id,
    name: id,
    path: `C:/work/${id}`,
    checkCommand: null,
    defaultModel: null,
    defaultMode: "ask",
    createdAt: AT,
    updatedAt: AT,
  };
}

export function threadNamed(id: string, change: Partial<Thread> = {}): Thread {
  return {
    id,
    projectId: "p1",
    title: id,
    profileId: "claude",
    model: { model: "opus-5" },
    mode: "ask",
    status: "idle",
    worktree: null,
    nativeSessionId: null,
    parent: null,
    team: null,
    archived: false,
    pinned: false,
    scratch: false,
    scratchDir: null,
    lifecycle: "active",
    snoozedUntil: null,
    autoSettle: "default",
    sortOrder: 0,
    linkedPr: null,
    queuedCount: 0,
    tokens: null,
    lastError: null,
    lastRunId: null,
    createdAt: AT,
    updatedAt: AT,
    ...change,
  };
}

export const CLAUDE: ProviderEntry = {
  profile: {
    id: "claude",
    kind: "claude",
    label: "Claude Code",
    binaryPath: null,
    enabled: true,
    lean: false,
    maxConcurrentSessions: 2,
  },
  capabilities: {
    permissionModes: ["ask", "plan"],
    supportsInterrupt: true,
    supportsResume: true,
    supportsFork: true,
    supportsSteer: true,
    supportsModelSwitch: true,
    supportsModeSwitch: true,
    supportsApprovals: true,
    supportsQuestions: true,
    supportsSystemPromptAppend: false,
    supportsMcpInjection: false,
    supportsImages: true,
    streamsCommandOutput: false,
    hasBackgroundWork: false,
    reportsQuota: false,
  },
  status: {
    profileId: "claude",
    installed: true,
    version: "1",
    signedIn: "yes",
    binaryPath: null,
    models: [{ id: "opus-5", label: "Opus", efforts: [], quotaPool: null }],
    warnings: [],
    checkedAt: AT,
  },
  quota: null,
};

type Question = Extract<RequestState["request"], { kind: "question" }>["questions"][number];

/** A question of an agent that waits for its answer; every part has two choices unless told. */
export function questionAsked(id: string, ...parts: (Partial<Question> & { id: string })[]) {
  const request: RequestState = {
    threadId: "t1",
    runId: "r1",
    status: "open",
    decision: null,
    resolvedAt: null,
    request: {
      kind: "question",
      id,
      title: "The agent asks",
      questions: parts.map((part) => ({
        prompt: `Which ${part.id}?`,
        choices: ["prod", "test"],
        multiSelect: false,
        allowFreeText: true,
        ...part,
      })),
      openedAt: AT,
    },
  };
  return request;
}

/** An answer a test gives when it wants to. */
export function heldAnswer<T>() {
  let give!: (value: T) => void;
  let refuse!: (reason: string) => void;
  const promise = new Promise<T>((resolve, reject) => {
    give = resolve;
    refuse = (reason) => reject(new Error(reason));
  });
  return { promise, give, refuse };
}

export interface FakeServer {
  readonly shell?: Partial<ShellSnapshot>;
  /** What a method answers; may be a promise, and may throw. Undefined answers `{}`. */
  answer?(method: string, params: Record<string, unknown>): unknown;
  /** The snapshot a thread sends when it is opened, or null while it is still on its way. */
  thread?(threadId: string): ThreadSnapshot | null;
}

export interface WorkbenchRig {
  readonly workbench: Workbench;
  readonly clock: { now: number };
  /** Every request but the ones the start makes. */
  readonly calls: { method: string; params: Record<string, unknown> }[];
  sent(method: string): Record<string, unknown>[];
  type(text: string): Promise<void>;
  press(name: string, extra?: KeyStroke): Promise<void>;
  /** Presses a key without waiting for what it started. */
  tap(name: string, extra?: KeyStroke): Promise<unknown>;
  screen(): string;
  toastText(): string | undefined;
  /** Sends a snapshot to whoever follows this kind of topic. */
  push(kind: Topic["kind"], snapshot: unknown): void;
  event(kind: Topic["kind"], event: unknown): void;
  end(kind: Topic["kind"], reason: string): void;
  /** How many topics of this kind are followed. */
  following(kind: Topic["kind"]): number;
  /** Shows the open thread with these requests. */
  ask(...requests: RequestState[]): void;
  /** Ends the server that this terminal started. */
  loseServer(reason: string): void;
  settle(): Promise<void>;
}

export function threadSnapshot(
  threadId: string,
  change: Partial<ThreadSnapshot> = {},
): ThreadSnapshot {
  return {
    thread: threadNamed(threadId),
    runs: [],
    items: [],
    requests: [],
    hasOlder: false,
    ...change,
  };
}

/** The real workbench on a server a test scripts. Its clock stands still until the test moves it. */
export async function openWorkbench(server: FakeServer = {}): Promise<WorkbenchRig> {
  const clock = { now: Date.parse("2026-12-01T10:05:00.000Z") };
  const calls: WorkbenchRig["calls"] = [];
  const followed: { topic: Topic; handlers: TopicSubscriptionHandlers<unknown, unknown> }[] = [];
  let lose: (reason: string) => void = () => {};
  const shell: ShellSnapshot = {
    projects: [projectNamed("p1")],
    threads: [threadNamed("t1")],
    teamRuns: [],
    providers: [CLAUDE],
    ...server.shell,
  };
  const client = {
    state: "open",
    onStateChange: () => () => {},
    connect: async () => {},
    close: () => {},
    request: async (method: string, params: Record<string, unknown>) => {
      if (method === "preferences.get") {
        const answer = server.answer?.(method, params);
        return answer ?? { defaultProfileId: "claude", defaultMode: "ask" };
      }
      calls.push({ method, params });
      return (await server.answer?.(method, params)) ?? {};
    },
    subscribe: (topic: Topic, handlers: TopicSubscriptionHandlers<unknown, unknown>) => {
      const entry = { topic, handlers };
      followed.push(entry);
      if (topic.kind === "shell") handlers.onSnapshot(shell, 1);
      if (topic.kind === "thread") {
        const snapshot =
          server.thread === undefined
            ? threadSnapshot(topic.threadId)
            : server.thread(topic.threadId);
        if (snapshot !== null) handlers.onSnapshot(snapshot, 1);
      }
      return () => {
        const index = followed.indexOf(entry);
        if (index >= 0) followed.splice(index, 1);
      };
    },
    uploadAttachment: async (path: string): Promise<Attachment> => ({
      id: path,
      kind: path.endsWith(".png") ? "image" : "file",
      name: path,
      mime: "application/octet-stream",
      path,
      bytes: 1,
    }),
  } as unknown as UrielClient;
  const workbench = createWorkbench({
    client,
    config: {
      serverUrl: "http://127.0.0.1:9",
      sessionToken: null,
      noColor: true,
      env: {},
      explicitUrl: true,
      autoStart: false,
      serverEntry: null,
    },
    stdin: new PassThrough() as unknown as NodeJS.ReadStream,
    stdout: new PassThrough() as unknown as NodeJS.WriteStream,
    theme: createTheme({ noColor: true }),
    now: () => clock.now,
    cwd: "C:/work/p1",
    onServerLost: (listener) => {
      lose = listener;
    },
  });
  await workbench.actions.start();

  const followers = (kind: Topic["kind"]) => followed.filter(({ topic }) => topic.kind === kind);
  const tap = (name: string, extra: KeyStroke = {}) =>
    workbench.handleKey({ name, ...(name === "return" ? { sequence: "\r" } : {}), ...extra });
  return {
    workbench,
    clock,
    calls,
    sent: (method) => calls.filter((call) => call.method === method).map(({ params }) => params),
    async type(text) {
      for (const char of text) {
        await workbench.handleKey({ name: char === " " ? "space" : char, sequence: char });
      }
    },
    async press(name, extra) {
      await tap(name, extra);
    },
    tap,
    screen: () => workbench.render({ width: 120, height: 34 }).rows.map(stripAnsi).join("\n"),
    toastText: () => workbench.state().toast?.text,
    push(kind, snapshot) {
      for (const { handlers } of followers(kind)) handlers.onSnapshot(snapshot, 2);
    },
    event(kind, event) {
      for (const { handlers } of followers(kind)) handlers.onEvent(event, 2);
    },
    end(kind, reason) {
      for (const { handlers } of followers(kind)) handlers.onEnd?.(reason);
    },
    following: (kind) => followers(kind).length,
    ask(...requests) {
      const open = workbench.state().thread;
      if (open === null) throw new Error("No thread is open");
      for (const { handlers } of followers("thread")) {
        handlers.onSnapshot({ ...open, requests }, 3);
      }
    },
    loseServer: (reason) => lose(reason),
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
}
