import type { PermissionMode, RequestState } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { StoreWriter } from "@/domain/persistence/store.js";

import { aThread } from "@tests/support/entities.js";

import {
  instructionRefusal,
  isAskModeOrLower,
  isStandingGrant,
  threadRefusal,
  unsentNotice,
} from "./restrictedTurn.js";

const answered = (kind: "allow_once" | "allow_always"): RequestState => ({
  threadId: "thread-1",
  runId: "run-1",
  request: {
    kind: "approval",
    id: "r1",
    subject: "command",
    title: "Run it",
    detail: "pnpm test",
    options: [{ id: "choice", label: "Choice", kind }],
    openedAt: "2026-12-26T00:00:00.000Z",
  },
  status: "answered",
  decision: { type: "option", optionId: "choice" },
  resolvedAt: "2026-12-26T00:00:01.000Z",
});

const lookup = (mode: PermissionMode, requests: RequestState[] = []) => ({
  getThread: () => aThread({ mode, team: null }),
  transaction: <T>(read: (tx: StoreWriter) => T): T =>
    read({ listRequests: () => requests } as unknown as StoreWriter),
});

describe("what a device without write access may drive", () => {
  it.each<[PermissionMode, boolean]>([
    ["plan", true],
    ["ask", true],
    ["edits", false],
    ["auto", false],
    ["full", false],
  ])("counts %s as ask mode or lower: %s", (mode, expected) => {
    expect(isAskModeOrLower(mode)).toBe(expected);
  });

  it("refuses a team agent in any mode and any other agent above ask mode", () => {
    const team = aThread({ mode: "plan", team: { runId: "r", taskId: null, role: "conductor" } });

    expect(threadRefusal(team)).toBe("drive a team agent");
    expect(threadRefusal(aThread({ mode: "full", team: null }))).toBe(
      "drive an agent above ask mode",
    );
    expect(threadRefusal(aThread({ mode: "ask", team: null }))).toBeNull();
  });

  it("refuses to instruct an agent that was ever told to always allow something", () => {
    expect(instructionRefusal(lookup("ask", [answered("allow_always")]), "thread-1")).toMatch(
      /always allow/,
    );
    expect(instructionRefusal(lookup("ask", [answered("allow_once")]), "thread-1")).toBeNull();
    expect(instructionRefusal(lookup("full"), "thread-1")).toBe("drive an agent above ask mode");
  });

  it("refuses to instruct a light thread, but not to stop one", () => {
    const light = aThread({ mode: "ask", team: null, light: true });

    expect(instructionRefusal({ ...lookup("ask"), getThread: () => light }, "thread-1")).toBe(
      "drive a light thread, which runs without the owner's hooks",
    );
    expect(threadRefusal(light)).toBeNull();
  });

  it("counts only an answer that allows more than this once as a standing one", () => {
    expect(isStandingGrant(answered("allow_always"))).toBe(true);
    expect(isStandingGrant(answered("allow_once"))).toBe(false);
    expect(isStandingGrant({ ...answered("allow_always"), decision: { type: "decline" } })).toBe(
      false,
    );
  });

  it("refuses to instruct an agent whose earlier answers cannot all be read", () => {
    const unreadable = {
      ...lookup("ask"),
      transaction: () => {
        throw new Error('Stored requests row "thread-1/r1" failed schema validation');
      },
    };

    expect(instructionRefusal(unreadable, "thread-1")).toMatch(/earlier answers cannot be read/);
  });

  it("leaves an unknown thread for the service to report", () => {
    const empty = { ...lookup("ask"), getThread: () => null };

    expect(instructionRefusal(empty, "gone")).toBeNull();
  });

  it("says why a message was not sent", () => {
    expect(unsentNotice("run-7", "drive an agent above ask mode")).toEqual({
      id: "unsent-run-7",
      type: "notice",
      status: "completed",
      level: "warning",
      text:
        "Not sent: this message came from a paired device without filesystem:write permission, " +
        "which cannot drive an agent above ask mode.",
    });
  });
});
