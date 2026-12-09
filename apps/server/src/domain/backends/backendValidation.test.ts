import { ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";

import {
  isCliId,
  maskSecret,
  slugifyProviderId,
  validateProviderInput,
  validateProviderUpdateInput,
} from "./backendValidation.js";

describe("validation", () => {
  it("recognizes valid CLI identifiers and rejects unknown ones", () => {
    expect(isCliId("claude")).toBe(true);
    expect(isCliId("codex")).toBe(true);
    expect(isCliId("opencode")).toBe(true);
    expect(isCliId("qwen")).toBe(true);
    expect(isCliId("unknown")).toBe(false);
    expect(isCliId(42)).toBe(false);
  });

  it("validates and normalizes a complete provider input", () => {
    const result = validateProviderInput("claude", {
      name: "  Anthropic Proxy  ",
      baseUrl: "https://proxy.example.com/v1/",
      modelName: "claude-sonnet-4-5",
      authToken: "sk-test-token-1234",
      maxContextLength: "200000",
      claudeAuthMode: "api_key",
    });

    expect(result).toEqual({
      name: "Anthropic Proxy",
      baseUrl: "https://proxy.example.com/v1",
      modelName: "claude-sonnet-4-5",
      authToken: "sk-test-token-1234",
      maxContextLength: 200000,
      claudeAuthMode: "api_key",
    });
  });

  it("allows blank maxContextLength as null", () => {
    const result = validateProviderInput("codex", {
      name: "Local Gateway",
      baseUrl: "http://127.0.0.1:8080/v1",
      modelName: "gpt-5.4",
      authToken: "tok-123",
      maxContextLength: "",
    });
    expect(result.maxContextLength).toBeNull();
  });

  it("rejects invalid URLs, credentials in URLs, and out-of-range context lengths", () => {
    expect(() =>
      validateProviderInput("claude", {
        name: "Bad URL",
        baseUrl: "ftp://example.com",
        modelName: "m",
        authToken: "tok",
        maxContextLength: null,
      }),
    ).toThrow(ValidationError);

    expect(() =>
      validateProviderInput("claude", {
        name: "Creds URL",
        baseUrl: "https://user:pass@example.com/v1",
        modelName: "m",
        authToken: "tok",
        maxContextLength: null,
      }),
    ).toThrow(ValidationError);

    expect(() =>
      validateProviderInput("claude", {
        name: "Tiny ctx",
        baseUrl: "https://example.com/v1",
        modelName: "m",
        authToken: "tok",
        maxContextLength: 100,
      }),
    ).toThrow(ValidationError);
  });

  it("keeps existing token when update omits or leaves authToken empty", () => {
    const update = validateProviderUpdateInput("claude", {
      name: "Renamed",
      authToken: "   ",
      maxContextLength: 128000,
    });
    expect(update).toEqual({ name: "Renamed", maxContextLength: 128000 });
    expect("authToken" in update).toBe(false);
  });

  it("masks secrets without revealing middle characters", () => {
    expect(maskSecret("sk-ant-1234567890abcd")).toBe("sk-a••••abcd");
    expect(maskSecret("short")).toBe("••••••••");
    expect(maskSecret("")).toBe("");
  });

  it("produces safe switchboard provider slugs", () => {
    expect(slugifyProviderId("My-Provider 01!")).toBe("switchboard_my-provider_01_");
    expect(slugifyProviderId("___")).toBe("switchboard_custom");
  });
});
