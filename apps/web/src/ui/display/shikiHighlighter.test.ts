import { describe, expect, it } from "vitest";

import { highlightCode, languageForPath, normalizeLanguage } from "./shikiHighlighter";

const SUPPORTED = [
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "json",
  "jsonc",
  "css",
  "html",
  "bash",
  "powershell",
  "python",
  "markdown",
  "yaml",
  "sql",
  "diff",
  "rust",
  "go",
  "toml",
];

describe("normalizeLanguage", () => {
  it("accepts every supported language and maps aliases onto them", () => {
    for (const language of SUPPORTED) expect(normalizeLanguage(language)).toBe(language);
    expect(normalizeLanguage(".TS")).toBe("typescript");
    expect(normalizeLanguage("sh")).toBe("bash");
    expect(normalizeLanguage("yml")).toBe("yaml");
  });

  it("rejects unsupported languages and inherited object keys", () => {
    expect(normalizeLanguage("brainfuck")).toBeNull();
    expect(normalizeLanguage("cpp")).toBeNull();
    expect(normalizeLanguage("constructor")).toBeNull();
    expect(normalizeLanguage("toString")).toBeNull();
    expect(normalizeLanguage("")).toBeNull();
    expect(normalizeLanguage(undefined)).toBeNull();
    expect(languageForPath("src/main.cpp")).toBeNull();
  });
});

describe("highlightCode", () => {
  it("falls back to plain text without throwing for an unsupported language", async () => {
    await expect(highlightCode("++++[>++++<-]", "brainfuck")).resolves.toBeNull();
    await expect(highlightCode("int main() {}", "cpp")).resolves.toBeNull();
    await expect(highlightCode("x", "constructor")).resolves.toBeNull();
  });

  it("skips highlighting for code over the size cap", async () => {
    await expect(highlightCode("a".repeat(100_001), "typescript")).resolves.toBeNull();
  });

  it("loads each supported grammar lazily and returns highlighted HTML", async () => {
    for (const language of SUPPORTED) {
      const html = await highlightCode("x", language);
      expect(html, language).not.toBeNull();
      expect(html, language).toContain("<pre");
    }
  }, 60_000);

  it("highlights real TypeScript with the CSS-variable theme", async () => {
    const html = await highlightCode("const answer: number = 42;", "ts");
    expect(html).toContain("var(--shiki-");
    expect(html).toContain("answer");
  });

  it("serves a repeat request for the same language from the loaded grammar", async () => {
    const first = await highlightCode("let a = 1", "typescript");
    const second = await highlightCode("let a = 1", "typescript");
    expect(second).toBe(first);
  });
});
