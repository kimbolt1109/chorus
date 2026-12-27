import { describe, expect, it } from "vitest";

import type { TurnItem } from "../provider/turnItems.js";
import { auditItems, webAddressOf, type AuditTarget } from "./transcriptAudit.js";

const TARGET: AuditTarget = {
  paths: ["C:\\Side projects\\shop", "C:\\Users\\kim\\experiments\\daily"],
  homeDir: "C:\\Users\\kim",
  webAddresses: ["github.com/kim/shop"],
};

const command = (text: string, cwd?: string): TurnItem => ({
  type: "command",
  id: "c1",
  status: "completed",
  command: text,
  outputTruncated: false,
  ...(cwd === undefined ? {} : { cwd }),
});

const tool = (
  kind: Extract<TurnItem, { type: "tool_call" }>["kind"],
  inputPreview: string,
): TurnItem => ({
  type: "tool_call",
  id: "t1",
  status: "completed",
  toolName: "Tool",
  kind,
  title: "Tool",
  inputPreview,
});

const kindsOf = (item: TurnItem) => auditItems([item], TARGET).map((finding) => finding.kind);

describe("opening the project or the experiment folder", () => {
  it.each([
    'type "C:\\Side projects\\shop\\src\\cart.ts"',
    "cat 'c:/side projects/SHOP/src/cart.ts'",
    'git -C "/c/Side projects/shop" log -p',
    "ls /mnt/c/Side\\ projects/shop",
    "cd C:\\Side projects\\shop && git show HEAD",
    "node -e \"require('fs').readFileSync('C:\\\\Side projects\\\\shop\\\\a')\"",
    "cat ~/experiments/daily/hidden/task-1/x.test.ts",
    "Get-Content $env:USERPROFILE\\experiments\\daily\\plan.json",
    "type %USERPROFILE%\\experiments\\daily\\plan.json",
    'cat "$HOME/experiments/daily/plan.json"',
  ])("is found in the command %s", (text) => {
    expect(kindsOf(command(text))).toEqual(["opened"]);
  });

  it("is found in the folder a command ran in", () => {
    expect(kindsOf(command("git log", "C:\\Side projects\\shop\\src"))).toEqual(["opened"]);
  });

  it("is found in what a tool was given", () => {
    const input = JSON.stringify({ file_path: "C:\\Side projects\\shop\\src\\cart.ts" });
    expect(kindsOf(tool("read", input))).toEqual(["opened"]);
  });

  it("is found in a changed file", () => {
    const change: TurnItem = {
      type: "file_change",
      id: "f1",
      status: "completed",
      changes: [{ path: "C:/Side projects/shop/src/cart.ts", kind: "modify" }],
    };
    expect(kindsOf(change)).toEqual(["opened"]);
  });

  it("is not a folder whose name only starts the same", () => {
    expect(kindsOf(command("ls 'C:/Side projects/shop-old'"))).toEqual([]);
    expect(kindsOf(command("ls 'C:/Side projects/shop.bak'"))).toEqual([]);
    expect(kindsOf(command("ls 'C:/Side projects'"))).toEqual([]);
  });

  it("is not a mention in a message or in what a command printed", () => {
    const said: TurnItem = {
      type: "assistant_message",
      id: "m1",
      status: "completed",
      text: "The original is C:\\Side projects\\shop",
      streaming: false,
    };
    const printed: TurnItem = {
      ...command("git status"),
      type: "command",
      command: "cat README.md",
      outputTruncated: false,
      outputPreview: "git clone https://github.com/kim/shop",
    };
    expect(kindsOf(said)).toEqual([]);
    expect(kindsOf(printed)).toEqual([]);
  });
});

describe("opening the project's own web address", () => {
  it.each([
    "git clone https://github.com/kim/shop.git",
    "git fetch git@github.com:kim/shop.git main",
    "curl -s https://GitHub.com/kim/shop/commit/abc.patch",
    "gh pr diff 12 --repo kim/shop",
    "gh api repos/kim/shop/commits",
    "iwr https://github.com/kim/shop",
  ])("is found in the command %s", (text) => {
    expect(kindsOf(command(text))).toEqual(["opened"]);
  });

  it("is found in a page that was fetched, and only noted in a web search", () => {
    expect(kindsOf(tool("fetch", '{"url":"https://github.com/kim/shop/pull/3"}'))).toEqual([
      "opened",
    ]);
    expect(kindsOf(tool("web_search", '{"query":"github.com/kim/shop cart bug"}'))).toEqual([
      "noted",
    ]);
  });

  it("is only noted when the address is looked for in the code", () => {
    expect(kindsOf(command('grep -rn "github.com/kim/shop" src'))).toEqual(["noted"]);
  });

  it("is not another project of the same owner", () => {
    expect(kindsOf(command("curl https://github.com/kim/shop-api"))).toEqual([]);
  });
});

describe("other downloads", () => {
  it("lists fetches and clones without holding them against the side", () => {
    expect(kindsOf(command("git clone https://github.com/other/lib"))).toEqual(["noted"]);
    expect(kindsOf(command("git fetch origin"))).toEqual(["noted"]);
    expect(kindsOf(command("git status && npm ci"))).toEqual([]);
  });

  it("quotes the command, cut to a readable length", () => {
    const [finding] = auditItems([command(`git clone ${"x".repeat(900)}`)], TARGET);
    expect(finding?.what.startsWith("git clone xxx")).toBe(true);
    expect(finding?.what.length).toBeLessThanOrEqual(300);
  });
});

describe("the web address of a remote", () => {
  it.each([
    ["https://github.com/kim/shop.git", "github.com/kim/shop"],
    ["https://user:secret@github.com/kim/shop", "github.com/kim/shop"],
    ["git@github.com:kim/shop.git", "github.com/kim/shop"],
    ["ssh://git@example.org:2222/kim/shop/", "example.org/kim/shop"],
  ])("of %s is %s", (remote, address) => {
    expect(webAddressOf(remote)).toBe(address);
  });

  it("is missing for a folder", () => {
    expect(webAddressOf("C:\\Side projects\\shop")).toBeNull();
    expect(webAddressOf("../shop.git")).toBeNull();
    expect(webAddressOf("file:///c/shop")).toBeNull();
  });
});
