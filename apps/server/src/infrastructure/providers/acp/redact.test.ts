import { describe, expect, it } from "vitest";

import { failureText, redactSecrets, redactedTail } from "@/infrastructure/providers/acp/redact.js";

describe("redactSecrets", () => {
  it("hides bearer tokens and authorization headers", () => {
    expect(redactSecrets("sent Bearer abcdefghijklmnop1234 to server")).toBe(
      "sent Bearer [redacted] to server",
    );
    expect(redactSecrets("Authorization: Basic dXNlcjpwYXNz\nnext")).toBe(
      "Authorization: [redacted]\nnext",
    );
  });

  it("hides the value of secret-named settings in key=value and JSON forms", () => {
    expect(redactSecrets("api_key=sk-abcdef0123456789abcdef and more")).toBe(
      "api_key=[redacted] and more",
    );
    expect(redactSecrets(`{"access_token": "abc.def", "ok": 1}`)).toBe(
      `{"access_token": "[redacted]", "ok": 1}`,
    );
  });

  it("strips query strings and fragments from sign-in links", () => {
    expect(redactSecrets("open https://accounts.example.com/o/auth?client_id=1&state=2 now")).toBe(
      "open https://accounts.example.com/o/auth?[redacted] now",
    );
    expect(redactSecrets("see https://example.com/docs")).toBe("see https://example.com/docs");
  });

  it("hides well-known credential shapes", () => {
    const text = [
      "ya29.A0ARrdaM-abcdefghijklmnop",
      "AIzaSyA1234567890abcdefghijkLMNOP",
      "ghp_abcdefghijklmnopqrstuvwxyz0123",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig",
    ].join(" ");
    expect(redactSecrets(text)).toBe("[redacted] [redacted] [redacted] [redacted]");
  });

  it("leaves ordinary text alone", () => {
    expect(redactSecrets("exit code 3: could not start")).toBe("exit code 3: could not start");
  });
});

describe("failureText", () => {
  it("redacts and keeps short text whole", () => {
    expect(failureText("password=hunter2 failed")).toBe("password=[redacted] failed");
  });

  it("cuts to the Failure.message limit of 4096 characters", () => {
    const text = failureText("x".repeat(6000));
    expect(text).toHaveLength(4096);
    expect(text.endsWith("…")).toBe(true);
  });

  it("cuts to a smaller limit when asked", () => {
    expect(failureText("abcdefghij", 5)).toBe("abcd…");
  });
});

describe("redactedTail", () => {
  it("keeps the last characters, redacted and trimmed", () => {
    expect(redactedTail("  first line\nsecret=abc123 last  ", 100)).toBe(
      "first line\nsecret=[redacted] last",
    );
    expect(redactedTail("0123456789", 4)).toBe("…6789");
  });
});
