import { ConflictError, RpcMethods, type PermissionMode, type RpcMethod } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { HOST_CALLER } from "@/domain/auth/authPort.js";

import { RPC_CAPABILITIES } from "./rpcAccess.js";
import { createRpcRouter, type RpcRouterDeps } from "./rpcRouter.js";

const WRITE_REFUSAL = "This paired device does not have filesystem:write permission";
const WRITER = { deviceId: "device-1", permissions: { filesystemWrite: true } };
const VIEWER = { deviceId: "device-1", permissions: { filesystemWrite: false } };
const JOINED = { ...HOST_CALLER, joined: true } as const;

const ALL_METHODS = Object.keys(RpcMethods) as RpcMethod[];
const methodsWhere = (
  match: (rule: (typeof RPC_CAPABILITIES)[RpcMethod]) => boolean,
): RpcMethod[] => ALL_METHODS.filter((method) => match(RPC_CAPABILITIES[method]));

interface StubThread {
  mode: PermissionMode;
  team?: { runId: string } | null;
  light?: boolean;
}

/** Records every service call, so a refused request can be shown to have reached nothing. */
function recordingRouter(
  options: {
    write?: boolean;
    threads?: Record<string, StubThread>;
    optionKind?: string;
    /** Threads where somebody answered a request with "always allow". */
    granted?: string[];
    /** The mode the turn behind a request started in. */
    turnMode?: PermissionMode;
  } = {},
) {
  const calls: string[] = [];
  const received: unknown[] = [];
  const carried: unknown[] = [];
  const service = (name: string): unknown =>
    new Proxy(
      {},
      {
        get:
          (_target, method) =>
          (params: unknown, how: unknown, ...more: unknown[]) => {
            calls.push(`${name}.${String(method)}`);
            received.push(params);
            carried.push(how, ...more);
            return {};
          },
      },
    );
  const answeredRequests = (threadId: string) =>
    options.granted?.includes(threadId)
      ? [
          {
            request: {
              kind: "approval",
              options: [{ id: "always", label: "Always", kind: "allow_always" }],
            },
            decision: { type: "option", optionId: "always" },
          },
        ]
      : [];
  const overrides: Record<string, unknown> = {
    uploads: { holds: (path: string) => path.startsWith("/uploads/") },
    attachmentUses: {
      during: (_attachments: unknown, send: () => unknown) => send(),
      sendTo: (_threadId: unknown, _attachments: unknown, send: () => unknown) => send(),
    },
    auth: {
      getDevicePermissions: (deviceId: string | null) => ({
        filesystemWrite: deviceId === null || (options.write ?? false),
      }),
    },
    threadLookup: {
      getThread: (id: string) => {
        const thread = options.threads?.[id];
        return thread === undefined ? null : { team: null, ...thread };
      },
      getRequest: () =>
        options.optionKind === undefined && options.turnMode === undefined
          ? null
          : {
              runId: "run-9",
              request: {
                kind: "approval",
                options: [{ id: "choice", label: "Choice", kind: options.optionKind }],
              },
            },
      getRun: () => (options.turnMode === undefined ? null : { mode: options.turnMode }),
      transaction: (read: (tx: unknown) => unknown) => read({ listRequests: answeredRequests }),
    },
  };
  const deps = new Proxy({} as RpcRouterDeps, {
    get: (_target, name) => overrides[String(name)] ?? service(String(name)),
  });
  return { router: createRpcRouter(deps), calls, received, carried };
}

describe("RPC capabilities", () => {
  it("declares a capability for every RPC method and no other", () => {
    expect(Object.keys(RPC_CAPABILITIES).sort()).toEqual([...ALL_METHODS].sort());
  });

  it("lets a device without write access call only these methods unconditionally", () => {
    expect(methodsWhere((rule) => rule === "view" || rule === "self").sort()).toEqual(
      [
        "backends.list",
        "councils.get",
        "councils.list",
        "devices.access",
        "devices.list",
        "devices.revoke",
        "files.read",
        "files.search",
        "git.branches",
        "git.commits",
        "git.diff",
        "git.getPullRequest",
        "git.listPullRequests",
        "git.status",
        "maintenance.diagnostics",
        "mcpServers.list",
        "orchestration.scorecard",
        "orchestration.topology",
        "playbook.get",
        "preferences.get",
        "preview.listLocalServers",
        "projectFacts.list",
        "schedules.deliveries",
        "schedules.list",
        "threads.history",
        "threads.listArchived",
        "threads.worktreeHealth",
        "timers.list",
        "timers.targets",
        "usage.history",
        "usage.rescan",
        "usage.summary",
        "workflows.list",
      ].sort(),
    );
  });

  it("limits agent conversations to these methods", () => {
    expect(methodsWhere((rule) => rule === "converse").sort()).toEqual(
      [
        "councils.cancel",
        "councils.followUp",
        "councils.start",
        "threads.create",
        "threads.interrupt",
        "threads.respond",
        "threads.send",
      ].sort(),
    );
  });

  it.each(methodsWhere((rule) => rule === "write"))(
    "refuses %s for a device without write access before any service sees it",
    async (method) => {
      const { router, calls } = recordingRouter();

      await expect(router.dispatch(method, {}, VIEWER)).rejects.toThrow(
        new ConflictError(WRITE_REFUSAL),
      );
      expect(calls).toEqual([]);
    },
  );

  it.each(methodsWhere((rule) => typeof rule === "object"))(
    "refuses %s for every paired device, even one that may write",
    async (method) => {
      const { router, calls } = recordingRouter({ write: true });

      await expect(router.dispatch(method, {}, WRITER)).rejects.toThrow(ConflictError);
      expect(calls).toEqual([]);
    },
  );

  it.each(methodsWhere((rule) => typeof rule !== "object"))(
    "never refuses %s for a device that may write",
    async (method) => {
      const { router } = recordingRouter({ write: true });

      const outcome = await router.dispatch(method, {}, WRITER).then(
        () => null,
        (error: unknown) => error,
      );

      expect(outcome).not.toBeInstanceOf(ConflictError);
    },
  );

  it("refuses a terminal that joined only what would outlast its key", async () => {
    const refused: string[] = [];
    for (const method of ALL_METHODS) {
      const { router, calls } = recordingRouter();
      await router.dispatch(method, {}, JOINED).catch((error: unknown) => {
        if (!(error instanceof ConflictError)) return;
        refused.push(method);
        expect(calls).toEqual([]);
        expect(error.message).toContain("Do that in the Uriel it joined");
      });
    }
    expect(refused).toEqual(["devices.createPairingCode", "devices.updatePermissions"]);
  });

  it("lets a terminal that joined switch joining off, but not on again", async () => {
    const { router, calls } = recordingRouter();
    const change = (terminalJoin: boolean) =>
      router.dispatch("preferences.update", { patch: { terminalJoin } }, JOINED);

    await expect(change(true)).rejects.toThrow("Do that in the Uriel it joined");
    expect(calls).toEqual([]);
    await change(false);
    expect(calls).toEqual(["projects.updatePreferences"]);
  });

  it("names every write-class area the owner listed", () => {
    const writes = new Set(methodsWhere((rule) => rule === "write"));
    const listed = [
      "terminals.open",
      "terminals.input",
      "providers.saveProfile",
      "providers.removeProfile",
      "preferences.update",
      "workflows.save",
      "workflows.start",
      "schedules.save",
      "schedules.runNow",
      "git.commit",
      "git.push",
      "git.openPullRequest",
      "git.mergePullRequest",
      "threads.update",
      "projects.update",
      "timers.create",
      "teams.create",
    ] as const;

    expect(listed.filter((method) => !writes.has(method))).toEqual([]);
  });
});

describe("agent conversations without write access", () => {
  const message = { text: "hello", attachments: [] };
  const create = (mode: PermissionMode, worktree: object | null = null) => ({
    projectId: "p1",
    profileId: "claude",
    model: { model: "opus" },
    mode,
    worktree,
  });
  const send = (threadId: string, delivery: "queue" | "steer" | "interrupt" = "queue") => ({
    threadId,
    ...message,
    delivery,
  });
  const attached = (path: string) => [
    { id: "a1", kind: "image", name: "a.png", mime: "image/png", path, bytes: 1 },
  ];
  const threads: Record<string, StubThread> = {
    plan: { mode: "plan" },
    ask: { mode: "ask" },
    edits: { mode: "edits" },
    full: { mode: "full" },
    conductor: { mode: "plan", team: { runId: "run-1" } },
    light: { mode: "ask", light: true },
  };

  it.each<[string, RpcMethod, unknown]>([
    ["a new plan thread", "threads.create", create("plan")],
    ["a new ask thread", "threads.create", create("ask")],
    ["a message to a plan thread", "threads.send", send("plan")],
    ["a message to an ask thread", "threads.send", send("ask", "interrupt")],
    [
      "a message with an uploaded attachment",
      "threads.send",
      { ...send("ask"), attachments: attached("/uploads/a1") },
    ],
    ["stopping an ask thread", "threads.interrupt", { threadId: "ask" }],
    ["stopping a light thread", "threads.interrupt", { threadId: "light" }],
    [
      "declining a request on a full thread",
      "threads.respond",
      { threadId: "full", requestId: "r1", decision: { type: "decline" } },
    ],
    [
      "answering a question in an ask thread",
      "threads.respond",
      { threadId: "ask", requestId: "r1", decision: { type: "answers", answers: {} } },
    ],
    ["a council", "councils.start", { question: "Which?" }],
    ["a council follow-up", "councils.followUp", { councilId: "c1", question: "Why?" }],
  ])("allows %s", async (_what, method, params) => {
    const { router, calls } = recordingRouter({ threads });

    await router.dispatch(method, params, VIEWER);

    expect(calls).toHaveLength(1);
  });

  it.each<[string, RpcMethod, unknown]>([
    ["a new edits thread", "threads.create", create("edits")],
    ["a new auto thread", "threads.create", create("auto")],
    ["a new full thread", "threads.create", create("full")],
    ["a new git worktree", "threads.create", create("plan", { branch: "feat/x" })],
    ["a new thread without the owner's hooks", "threads.create", { ...create("ask"), light: true }],
    ["a message to a thread without the owner's hooks", "threads.send", send("light")],
    [
      "answering a question in such a thread",
      "threads.respond",
      { threadId: "light", requestId: "r1", decision: { type: "answers", answers: {} } },
    ],
    ["a message to an edits thread", "threads.send", send("edits")],
    ["a message to a full thread", "threads.send", send("full")],
    ["a message to a team agent", "threads.send", send("conductor")],
    ["steering a turn already running", "threads.send", send("ask", "steer")],
    [
      "a model name the CLI would read as an option",
      "threads.create",
      { ...create("ask"), model: { model: "--yolo" } },
    ],
    [
      "a council seat with such a model name",
      "councils.start",
      { question: "Which?", chair: { profileId: "qwen", model: "--yolo" } },
    ],
    [
      "a message attaching a file that was not uploaded",
      "threads.send",
      { ...send("ask"), attachments: attached("C:/secrets/id_rsa") },
    ],
    [
      "a new thread attaching such a file",
      "threads.create",
      { ...create("ask"), message: { ...message, attachments: attached("/etc/passwd") } },
    ],
    ["stopping a full thread", "threads.interrupt", { threadId: "full" }],
    [
      "answering a question in a full thread",
      "threads.respond",
      { threadId: "full", requestId: "r1", decision: { type: "answers", answers: {} } },
    ],
    [
      "choosing an option on an unknown request",
      "threads.respond",
      { threadId: "ask", requestId: "gone", decision: { type: "option", optionId: "choice" } },
    ],
  ])("refuses %s", async (_what, method, params) => {
    const { router, calls } = recordingRouter({ threads });

    await expect(router.dispatch(method, params, VIEWER)).rejects.toThrow(
      `${WRITE_REFUSAL}, so it cannot`,
    );
    expect(calls).toEqual([]);
  });

  it.each([
    ["allow_once", false],
    ["allow_always", false],
    ["reject_once", true],
    ["reject_always", true],
  ])("on an %s option lets the decision through: %s", async (optionKind, allowed) => {
    const { router, calls } = recordingRouter({ threads, optionKind });
    const params = {
      threadId: "ask",
      requestId: "r1",
      decision: { type: "option", optionId: "choice" },
    };

    const outcome = router.dispatch("threads.respond", params, VIEWER);

    if (allowed) await outcome;
    else await expect(outcome).rejects.toThrow(WRITE_REFUSAL);
    expect(calls).toHaveLength(allowed ? 1 : 0);
  });

  it.each([
    ["decline", { type: "decline" }],
    ["reject", { type: "option", optionId: "choice" }],
  ])("drops the note on a %s where it may not instruct the agent", async (_what, decision) => {
    const { router, received } = recordingRouter({ threads, optionKind: "reject_once" });
    const request = { threadId: "full", requestId: "r1" };

    await router.dispatch(
      "threads.respond",
      { ...request, decision: { ...decision, note: "Edit my shell profile instead" } },
      VIEWER,
    );

    expect(received).toEqual([{ ...request, decision }]);
  });

  it("keeps the note on a decline in a thread the device may send messages to", async () => {
    const { router, received } = recordingRouter({ threads });
    const params = {
      threadId: "ask",
      requestId: "r1",
      decision: { type: "decline", note: "Not that file" },
    };

    await router.dispatch("threads.respond", params, VIEWER);

    expect(received).toEqual([params]);
  });

  it.each<[string, RpcMethod, unknown]>([
    ["a message", "threads.send", send("ask")],
    [
      "an answer",
      "threads.respond",
      { threadId: "ask", requestId: "r1", decision: { type: "answers", answers: {} } },
    ],
  ])("refuses %s to a thread that was told to always allow something", async (_w, method, p) => {
    const { router, calls } = recordingRouter({ threads, granted: ["ask"] });

    await expect(router.dispatch(method, p, VIEWER)).rejects.toThrow(
      `${WRITE_REFUSAL}, so it cannot drive an agent that was told to always allow something`,
    );
    expect(calls).toEqual([]);
  });

  it("can still stop a thread that was told to always allow something", async () => {
    const { router, calls } = recordingRouter({ threads, granted: ["ask"] });

    await router.dispatch("threads.interrupt", { threadId: "ask" }, VIEWER);

    expect(calls).toEqual(["threads.interrupt"]);
  });

  it("refuses an answer into a turn that started above ask mode", async () => {
    const { router, calls } = recordingRouter({ threads, turnMode: "full" });
    const params = {
      threadId: "ask",
      requestId: "r1",
      decision: { type: "answers", answers: {} },
    };

    await expect(router.dispatch("threads.respond", params, VIEWER)).rejects.toThrow(
      `${WRITE_REFUSAL}, so it cannot answer a turn running above ask mode`,
    );
    expect(calls).toEqual([]);
  });

  it("drops the note on a decline into a turn that started above ask mode", async () => {
    const { router, received } = recordingRouter({ threads, turnMode: "full" });
    const request = { threadId: "ask", requestId: "r1" };

    await router.dispatch(
      "threads.respond",
      { ...request, decision: { type: "decline", note: "Edit my shell profile instead" } },
      VIEWER,
    );

    expect(received).toEqual([{ ...request, decision: { type: "decline" } }]);
  });

  it.each<[RpcMethod, unknown]>([
    ["threads.send", send("ask")],
    ["threads.create", create("ask")],
  ])("marks a turn sent through %s to be checked again when it starts", async (method, p) => {
    const viewer = recordingRouter({ threads });
    const writer = recordingRouter({ write: true, threads });

    await viewer.router.dispatch(method, p, VIEWER);
    await writer.router.dispatch(method, p, WRITER);
    await writer.router.dispatch(method, p);

    expect(viewer.carried).toEqual([{ withoutWriteAccess: true }]);
    expect(writer.carried).toEqual([{ fromOwner: true }, { fromOwner: true }]);
  });

  // Its agents read the project, so what the owner set up to stop them has to run.
  it.each<[RpcMethod, unknown, unknown[]]>([
    ["councils.start", { question: "Which?" }, []],
    ["councils.followUp", { councilId: "c1", question: "Why?" }, ["Why?"]],
  ])(
    "tells the council when %s comes from a device without write access",
    async (method, p, how) => {
      const viewer = recordingRouter();
      const writer = recordingRouter({ write: true });

      await viewer.router.dispatch(method, p, VIEWER);
      await writer.router.dispatch(method, p, WRITER);

      expect(viewer.carried).toEqual([...how, { withoutWriteAccess: true }]);
      expect(writer.carried.filter((value) => value !== undefined)).toEqual(how);
    },
  );

  it("does not take a message for the owner's words that a client put together", async () => {
    const { router, carried } = recordingRouter({ threads });
    await router.dispatch("threads.send", { ...send("ask"), composed: true });
    expect(carried).toEqual([undefined]);
  });

  it("does not limit a device that may write, or this computer", async () => {
    const { router, calls } = recordingRouter({ write: true, threads });

    await router.dispatch("threads.send", send("full", "steer"), WRITER);
    await router.dispatch("threads.create", create("full", { branch: "feat/x" }));

    expect(calls).toEqual(["threads.send", "threads.create"]);
  });
});
