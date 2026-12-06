import type { RuntimeRequest } from "@chorus/core";
import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { APPROVAL_OPTIONS } from "./requestFlow.js";
import { verdictFor } from "./requestDecisions.js";

const APPROVAL: RuntimeRequest = {
  kind: "approval",
  id: "req-1",
  subject: "command",
  title: "Run a command",
  detail: "pnpm test",
  options: [...APPROVAL_OPTIONS],
  openedAt: "2026-12-06T12:00:00.000Z",
};

const QUESTION: RuntimeRequest = {
  kind: "question",
  id: "req-2",
  title: "Where?",
  questions: [
    {
      id: "target",
      prompt: "Pick",
      choices: ["docs", "src"],
      multiSelect: false,
      allowFreeText: true,
    },
  ],
  openedAt: "2026-12-06T12:00:00.000Z",
};

describe("verdictFor approvals", () => {
  it("allows once without remembering", () => {
    expect(verdictFor(APPROVAL, { type: "option", optionId: "allow_once" })).toEqual({
      status: "allowed",
      remember: false,
    });
  });

  it("allows and remembers for allow_always", () => {
    expect(verdictFor(APPROVAL, { type: "option", optionId: "allow_always" })).toEqual({
      status: "allowed",
      remember: true,
    });
  });

  it("rejects for reject_once and for a decline", () => {
    expect(verdictFor(APPROVAL, { type: "option", optionId: "reject_once" })).toEqual({
      status: "rejected",
    });
    expect(verdictFor(APPROVAL, { type: "decline" })).toEqual({ status: "rejected" });
  });

  it("refuses an option the request does not offer", () => {
    expect(() => verdictFor(APPROVAL, { type: "option", optionId: "bogus" })).toThrow(
      ValidationError,
    );
  });

  it("refuses answers, which only questions take", () => {
    expect(() => verdictFor(APPROVAL, { type: "answers", answers: {} })).toThrow(ValidationError);
  });
});

describe("verdictFor questions", () => {
  it("returns the answers keyed by question id", () => {
    expect(verdictFor(QUESTION, { type: "answers", answers: { target: "src" } })).toEqual({
      status: "answered",
      answers: { target: "src" },
    });
  });

  it("declines a question on a decline decision", () => {
    expect(verdictFor(QUESTION, { type: "decline" })).toEqual({ status: "declined" });
  });

  it("refuses an answer keyed by a question the request does not have", () => {
    expect(() => verdictFor(QUESTION, { type: "answers", answers: { nope: "x" } })).toThrow(
      ValidationError,
    );
  });

  it("refuses an option, which only approvals take", () => {
    expect(() => verdictFor(QUESTION, { type: "option", optionId: "allow_once" })).toThrow(
      ValidationError,
    );
  });
});
