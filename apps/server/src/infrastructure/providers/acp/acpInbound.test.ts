import type { AdapterEvent, TurnItem } from "@chorus/core";
import { afterEach, describe, expect, it } from "vitest";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";
import { ApprovalDesk } from "@/infrastructure/providers/acp/acpApprovals.js";
import { genericFlavor } from "@/infrastructure/providers/acp/acpFlavor.js";
import { InboundRouter, type InboundTurn } from "@/infrastructure/providers/acp/acpInbound.js";
import { genericToolFacts } from "@/infrastructure/providers/acp/acpToolCalls.js";
import { IdleGuard, TurnLedger } from "@/infrastructure/providers/acp/acpTurn.js";
import { recordingLogger } from "@tests/support/loggers.js";

interface Rig {
  router: InboundRouter;
  events: AdapterEvent[];
  items: TurnItem[];
  entries: ReturnType<typeof recordingLogger>["entries"];
  turn: InboundTurn;
  state: { turn: InboundTurn | null; sessionId: string | null; signInLinks: number };
  configUpdates: Array<{ sessionUpdate: string; [key: string]: unknown }>;
}

const guards: IdleGuard[] = [];
afterEach(() => {
  for (const guard of guards.splice(0)) guard.stop();
});

function rig(
  overrides: { withTurn?: boolean; sessionId?: string | null; readOnly?: boolean } = {},
): Rig {
  const { logger, entries } = recordingLogger();
  const events: AdapterEvent[] = [];
  const items: TurnItem[] = [];
  let next = 0;
  const desk = new ApprovalDesk({
    emit: (event) => events.push(event),
    newId: () => `req-${(next += 1)}`,
    clock: () => "2026-12-05T20:00:00.000Z",
  });
  const guard = new IdleGuard({
    idleMs: 60_000,
    commandMs: 60_000,
    isWaitingOnUser: () => false,
    isCommandRunning: () => false,
    onHung: () => undefined,
  });
  guards.push(guard);
  const configUpdates: Rig["configUpdates"] = [];
  const turn: InboundTurn = {
    interrupted: false,
    guard,
    ledger: new TurnLedger({
      emit: (item) => items.push(item),
      newId: () => `item-${(next += 1)}`,
      normalizeToolCall: genericToolFacts,
      usageEndsReply: false,
      onIgnored: () => undefined,
    }),
  };
  const state = {
    turn: overrides.withTurn === false ? null : turn,
    sessionId: overrides.sessionId === undefined ? "s1" : overrides.sessionId,
    signInLinks: 0,
  };
  const router = new InboundRouter({
    log: logger,
    desk,
    flavor: genericFlavor,
    sessionId: () => state.sessionId,
    turn: () => state.turn,
    onConfigUpdate: (update) => configUpdates.push(update),
    onSignInLink: () => {
      state.signInLinks += 1;
    },
    readOnly: () => overrides.readOnly === true,
  });
  return { router, events, items, entries, turn, state, configUpdates };
}

const messageUpdate = (sessionId: string, text: string) => ({
  sessionId,
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
});

describe("InboundRouter notifications", () => {
  it("feeds a session update of the running turn into its ledger", () => {
    const { router, items } = rig();
    router.onNotification("session/update", messageUpdate("s1", "hi"));
    expect(items).toMatchObject([{ type: "assistant_message", text: "hi" }]);
  });

  it("logs, but does not apply, an update that arrives with no turn open", () => {
    const { router, items, entries } = rig({ withTurn: false });
    router.onNotification("session/update", messageUpdate("s1", "late"));
    expect(items).toEqual([]);
    expect(entries).toMatchObject([{ level: "debug", message: "late update outside a turn" }]);
  });

  it("ignores updates for another session", () => {
    const { router, items } = rig();
    router.onNotification("session/update", messageUpdate("other", "x"));
    expect(items).toEqual([]);
  });

  it("accepts updates while the session id is still unknown", () => {
    const { router, items } = rig({ sessionId: null });
    router.onNotification("session/update", messageUpdate("anything", "x"));
    expect(items).toHaveLength(1);
  });

  it("hands the agent's own config and mode changes on, during a turn or outside one", () => {
    const during = rig();
    during.router.onNotification("session/update", {
      sessionId: "s1",
      update: { sessionUpdate: "current_mode_update", currentModeId: "plan" },
    });
    expect(during.configUpdates).toEqual([
      { sessionUpdate: "current_mode_update", currentModeId: "plan" },
    ]);
    expect(during.entries).toEqual([]);

    const outside = rig({ withTurn: false });
    outside.router.onNotification("session/update", {
      sessionId: "s1",
      update: { sessionUpdate: "config_option_update", configOptions: [] },
    });
    expect(outside.configUpdates).toHaveLength(1);
    expect(outside.entries).toEqual([]);
  });

  it("does not hand on a config change meant for another session", () => {
    const { router, configUpdates } = rig();
    router.onNotification("session/update", {
      sessionId: "other",
      update: { sessionUpdate: "current_mode_update", currentModeId: "plan" },
    });
    expect(configUpdates).toEqual([]);
  });

  it("skips malformed updates and other notifications without throwing", () => {
    const { router, items, entries } = rig();
    router.onNotification("session/update", { nope: true });
    router.onNotification("$/progress", {});
    expect(items).toEqual([]);
    expect(entries.map((entry) => entry.level)).toEqual(["debug", "debug"]);
  });
});

describe("InboundRouter requests", () => {
  const permission = (toolCallId = "t1") => ({
    sessionId: "s1",
    toolCall: { toolCallId, kind: "execute", rawInput: { command: "ls" } },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  });

  it("opens an approval for a permission request during a turn and waits for the answer", async () => {
    const { router, events, items } = rig();
    const reply = router.onRequest("session/request_permission", permission());
    expect(events).toMatchObject([{ type: "request.opened", request: { id: "req-1" } }]);
    expect(items).toMatchObject([{ id: "t1", type: "command", status: "running" }]);
    let settled = false;
    void reply.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it("answers a permission request that arrives with no turn open as cancelled", async () => {
    const { router, events, entries } = rig({ withTurn: false });
    await expect(router.onRequest("session/request_permission", permission())).resolves.toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(events).toEqual([]);
    expect(entries[0]).toMatchObject({ level: "warn" });
  });

  it("answers a permission request that arrives after the turn was interrupted as cancelled", async () => {
    const { router, events, turn, entries } = rig();
    turn.interrupted = true;
    await expect(router.onRequest("session/request_permission", permission())).resolves.toEqual({
      outcome: { outcome: "cancelled" },
    });
    expect(events).toEqual([]);
    expect(entries[0]).toMatchObject({
      level: "warn",
      fields: { hasTurn: true, interrupted: true },
    });
  });

  it("cancels agy's native questions, which are not approvals", async () => {
    const { router, events } = rig();
    await expect(
      router.onRequest("session/request_permission", permission("interaction_3")),
    ).resolves.toEqual({ outcome: { outcome: "cancelled" } });
    expect(events).toEqual([]);
  });

  it("rejects a permission request with unusable params", async () => {
    const { router } = rig();
    await expect(router.onRequest("session/request_permission", { junk: 1 })).rejects.toMatchObject(
      {
        code: -32602,
      },
    );
  });

  describe("in a read-only session", () => {
    const toolPermission = (kind: string | undefined) => ({
      sessionId: "s1",
      toolCall: { toolCallId: "t9", ...(kind === undefined ? {} : { kind }), rawInput: {} },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });

    it.each(["edit", "delete", "move", "execute", "fetch", "other", "switch_mode", undefined])(
      "declines a %s request without asking the user",
      async (kind) => {
        const { router, events, entries } = rig({ readOnly: true });
        await expect(
          router.onRequest("session/request_permission", toolPermission(kind)),
        ).resolves.toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
        expect(events).toEqual([]);
        expect(entries.at(-1)).toMatchObject({ level: "warn", fields: { kind } });
      },
    );

    it("cancels instead when the agent offered no way to decline", async () => {
      const { router } = rig({ readOnly: true });
      const request = toolPermission("edit");
      request.options = [{ optionId: "allow", name: "Allow", kind: "allow_once" }];
      await expect(router.onRequest("session/request_permission", request)).resolves.toEqual({
        outcome: { outcome: "cancelled" },
      });
    });

    it.each(["read", "search", "think"])("still asks the user about a %s request", (kind) => {
      const { router, events } = rig({ readOnly: true });
      void router.onRequest("session/request_permission", toolPermission(kind));
      expect(events).toMatchObject([{ type: "request.opened" }]);
    });

    it("asks about an edit when the session is not read-only", () => {
      const { router, events } = rig();
      void router.onRequest("session/request_permission", toolPermission("edit"));
      expect(events).toMatchObject([{ type: "request.opened" }]);
    });
  });

  it("cancels an elicitation form it cannot show", async () => {
    const { router } = rig();
    await expect(router.onRequest("elicitation/create", {})).resolves.toEqual({ action: "cancel" });
  });

  it("answers a client method it does not implement with method-not-found", async () => {
    const { router } = rig();
    const failure = await router
      .onRequest("fs/read_text_file", {})
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(JsonRpcError);
    expect(failure).toMatchObject({ code: -32601 });
  });
});

describe("InboundRouter noise", () => {
  it("notes a sign-in prompt printed on stdout", () => {
    const { router, state } = rig();
    router.onProtocolError("Open the following link to authenticate the ACP server: https://x?y=1");
    router.onProtocolError("some other noise");
    expect(state.signInLinks).toBe(1);
  });

  it("logs a skipped line without its query string or secrets", () => {
    const { router, entries } = rig();
    router.onProtocolError("token=abcdef12345 and more");
    expect(JSON.stringify(entries)).not.toContain("abcdef12345");
  });

  it("redacts a long Bearer token straddling character 60 before cutting the preview", () => {
    const { router, entries } = rig();
    const straddling = `${"x".repeat(48)} Bearer abcd1234567890secret`;
    router.onProtocolError(straddling);
    const preview = entries[0]?.fields?.preview;
    expect(typeof preview).toBe("string");
    expect((preview as string).length).toBeLessThanOrEqual(60);
    expect(preview).not.toContain("abcd");
    expect(preview).not.toContain("1234567890secret");
  });
});
