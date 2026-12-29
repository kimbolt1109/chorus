import { describe, expect, it } from "vitest";

import { mcpTitle, targetTitle } from "./toolTitles.js";

const CWD = "C:\\lab";

describe("tool titles", () => {
  it.each([
    [{ file_path: "C:\\lab\\src\\a.ts" }, "src\\a.ts"],
    [{ file_path: "C:\\lab\\src\\a.ts", offset: 10, limit: 50 }, "src\\a.ts lines 10-59"],
    [{ file_path: "C:\\lab\\src\\a.ts", offset: 10 }, "src\\a.ts from line 10"],
    [{ filePath: "C:\\lab\\src\\a.ts", limit: 50 }, "src\\a.ts lines 1-50"],
    [{ file_path: "C:\\lab\\paper.pdf", pages: "1-5" }, "paper.pdf pages 1-5"],
    [{ path: "D:\\notes.md" }, "D:\\notes.md"],
    [{ path: "C:\\lab" }, "C:\\lab"],
    [{ offset: 3 }, undefined],
    ["a.ts", undefined],
  ])("names the file and lines a read asks for: %j", (input, title) => {
    expect(targetTitle("read", input, CWD)).toBe(title);
  });

  it.each([
    [{ pattern: "TODO", path: "C:\\lab\\src" }, "TODO in src"],
    [{ pattern: "TODO", path: "C:\\lab" }, "TODO"],
    [{ pattern: "TODO", glob: "*.ts" }, "TODO in *.ts"],
    [{ pattern: "**/*.md" }, "**/*.md"],
    [{ query: "TODO", path: "src" }, "TODO in src"],
    [{ pattern: "one\n  two" }, "one two"],
    [{ path: "src" }, undefined],
  ])("names the pattern and folder of a search: %j", (input, title) => {
    expect(targetTitle("search", input, CWD)).toBe(title);
  });

  it("names the address of a fetch and the words of a web search", () => {
    const url = "https://example.com/docs";
    expect(targetTitle("fetch", { url, prompt: "Summarise" })).toBe(url);
    expect(targetTitle("web_search", { query: "zod discriminated union" })).toBe(
      "zod discriminated union",
    );
    expect(targetTitle("fetch", {})).toBeUndefined();
    expect(targetTitle("other", { query: "x" })).toBeUndefined();
  });

  it("shortens a very long target", () => {
    const title = targetTitle("search", { pattern: "x".repeat(5000) });
    expect(title).toHaveLength(200);
    expect(title?.endsWith("…")).toBe(true);
  });

  it.each([
    [{ title: "A bug", body: "It fails" }, "github create_issue: A bug"],
    [{ body: "x".repeat(500), title: "A bug" }, "github create_issue: A bug"],
    [{ body: "two\nlines", number: 12 }, "github create_issue: 12"],
    [{ api_key: "k-1", accessToken: "t-1", title: "A bug" }, "github create_issue: A bug"],
    [{ password: "hunter2" }, "github create_issue"],
    [{ ServerName: "github", Arguments: { title: "A bug" } }, "github create_issue: A bug"],
    [{ draft: true, labels: ["ui"] }, "github create_issue"],
    [{}, "github create_issue"],
    [undefined, "github create_issue"],
  ])("names the server, the tool and the first short argument: %j", (input, title) => {
    expect(mcpTitle("github create_issue", input)).toBe(title);
  });

  it.each([
    "auth",
    "basicAuth",
    "authorization",
    "key",
    "apiKey",
    "x-api-key",
    "SSH_KEY",
    "pwd",
    "userPwd",
    "pass",
    "passphrase",
    "bearer",
    "creds",
  ])("leaves out an argument whose name says it is a credential: %s", (name) => {
    expect(mcpTitle("db query", { [name]: "hunter2", sql: "select 1" })).toBe("db query: select 1");
  });

  it.each([
    "sk-live-123",
    "sk_test_123",
    "ghp_16C7e42F",
    "github_pat_11AA",
    "glpat-abc",
    "xoxb-123",
    "AIzaSecret",
    "AKIAIOSFODNN7",
    "eyJhbGciOiJIUzI1NiJ9.e30.x",
    "Bearer abc",
    "postgres://admin:hunter2@db/main",
  ])("leaves out a value that looks like a credential: %s", (value) => {
    expect(mcpTitle("db query", { target: value, sql: "select 1" })).toBe("db query: select 1");
  });

  it.each([
    [{ issueKey: "PROJ-12" }, "PROJ-12"],
    [{ project_key: "PROJ" }, "PROJ"],
    [{ author: "ada" }, "ada"],
    [{ keyword: "zod" }, "zod"],
    [{ compass: "north" }, "north"],
    [{ language: "sk-SK" }, "sk-SK"],
    [{ url: "https://example.com/@ada" }, "https://example.com/@ada"],
  ])("still shows an argument that only resembles one: %j", (input, shown) => {
    expect(mcpTitle("db query", input)).toBe(`db query: ${shown}`);
  });
});
