import { describe, expect, it } from "vitest";

import { JsonRpcError } from "@/infrastructure/process/jsonRpcPeer.js";

import { codexFailure, redactText, resetTime } from "./codexFailure.js";

describe("Codex failure and credential redaction", () => {
  it("strips tracing escapes and redacts authorization, cookies and command options", () => {
    const input =
      "\x1b[31mERROR\x1b[0m\nAuthorization: Bearer opaque-auth\nCookie: opaque-cookie; session=opaque-session\ncodex --api-key opaque-key\nOPENAI_API_KEY=sk-private-example";
    const safe = redactText(input);
    expect(safe).toContain("ERROR\nAuthorization: [redacted]");
    expect(safe).not.toMatch(/opaque-|sk-private|\[31m/);
  });

  it("classifies usage limits and retains the known reset time", () => {
    const reset = "2026-12-05T17:28:47.000Z";
    expect(
      codexFailure({ message: "Try again", codexErrorInfo: "usageLimitExceeded" }, reset),
    ).toMatchObject({ class: "usage_limit", retryable: true, resetsAt: reset });
    const rpc = new JsonRpcError(-32600, "Request rejected", {
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } },
      resetsAt: 1796491727,
    });
    expect(codexFailure(rpc)).toMatchObject({
      class: "usage_limit",
      retryable: true,
      resetsAt: reset,
    });
    expect(codexFailure({ message: "Other", codexErrorInfo: {} }).class).toBe("provider_error");
  });

  it.each([
    ["serverOverloaded"],
    ["internalServerError"],
    [{ httpConnectionFailed: { httpStatusCode: null } }],
    [{ responseStreamConnectionFailed: { httpStatusCode: 502 } }],
    [{ responseStreamDisconnected: { httpStatusCode: null } }],
    [{ responseTooManyFailedAttempts: { httpStatusCode: 503 } }],
  ])("marks an outage, %j, as worth trying again", (codexErrorInfo) => {
    const failure = codexFailure({ message: "No answer", codexErrorInfo });
    expect(failure).toMatchObject({ class: "provider_error", retryable: true, outage: true });
    expect(JSON.stringify(codexErrorInfo)).toContain(failure.code);
  });

  it.each([
    "stream disconnected before completion: error sending request",
    "stream disconnected before completion: Transport error: network error: error decoding response body",
  ])("reads a lost connection that Codex only names in words: %s", (message) => {
    const failure = codexFailure({ message, codexErrorInfo: "other" });
    expect(failure).toMatchObject({ class: "provider_error", retryable: true, outage: true });
    const other = codexFailure({ message: "Something else", codexErrorInfo: "other" });
    expect(other.retryable).toBe(false);
  });

  it("does not try again when the server refused the request itself", () => {
    const refused = { responseStreamConnectionFailed: { httpStatusCode: 400 } };
    expect(codexFailure({ message: "No", codexErrorInfo: refused })).toMatchObject({
      class: "provider_error",
      code: "responseStreamConnectionFailed",
      retryable: false,
    });
    const unknown = { somethingNew: { httpStatusCode: 503 } };
    expect(codexFailure({ message: "No", codexErrorInfo: unknown }).retryable).toBe(false);
  });

  it("names a missing rollout as a lost session, so the thread can start a new one", () => {
    const gone = codexFailure(new JsonRpcError(-32600, "no rollout found for thread id abc"));
    expect(gone.code).toBe("resume_target_not_found");
    const busy = codexFailure(new JsonRpcError(-32600, "thread not loaded"));
    expect(busy.code).not.toBe("resume_target_not_found");
  });

  it("caps provider messages and classifies a missing rollout or expired login", () => {
    expect(codexFailure(new JsonRpcError(-32600, "no rollout found for thread id abc")).class).toBe(
      "validation_error",
    );
    expect(codexFailure({ message: "Sign-in needed", codexErrorInfo: "unauthorized" }).class).toBe(
      "auth",
    );
    const failure = codexFailure(new Error(`access_token=private-value ${"x".repeat(5000)}`));
    expect(failure.message).toHaveLength(4096);
    expect(failure.message).not.toContain("private-value");
  });

  it("accepts an epoch in seconds or an ISO time and ignores invalid reset times", () => {
    expect(resetTime(1796491727)).toBe("2026-12-05T17:28:47.000Z");
    expect(resetTime("2026-12-05T17:28:47Z")).toBe("2026-12-05T17:28:47.000Z");
    expect(resetTime(Infinity)).toBeUndefined();
    expect(resetTime("soon")).toBeUndefined();
  });
});
