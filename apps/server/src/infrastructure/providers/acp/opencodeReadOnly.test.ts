import { describe, expect, it } from "vitest";

import { readOnlyConfigContent } from "@/infrastructure/providers/acp/opencodeReadOnly.js";

interface Rule {
  action: string;
  resource: string;
  effect: string;
}

function rules(content: string): Rule[] {
  return (JSON.parse(content) as { permissions: Rule[] }).permissions;
}

/** OpenCode applies the last rule that matches, so evaluate the list the same way. */
function effectOf(list: Rule[], action: string, resource: string): string {
  const matching = list.filter(
    (rule) =>
      (rule.action === "*" || rule.action === action) &&
      (rule.resource === "*" ||
        rule.resource === resource ||
        (rule.resource.startsWith("*") && resource.endsWith(rule.resource.slice(1)))),
  );
  return matching.at(-1)?.effect ?? "none";
}

describe("readOnlyConfigContent", () => {
  const list = rules(readOnlyConfigContent(undefined));

  it("denies everything first, then allows only reading and searching", () => {
    expect(list[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
    for (const action of ["read", "grep", "glob"]) {
      expect(effectOf(list, action, "src/index.ts")).toBe("allow");
    }
  });

  it("denies writing, shell commands, fetching, searching the web and sub-agents", () => {
    for (const action of ["edit", "write", "patch", "shell", "bash", "webfetch", "websearch"]) {
      expect(effectOf(list, action, "anything")).toBe("deny");
    }
    expect(effectOf(list, "subagent", "general")).toBe("deny");
    expect(effectOf(list, "external_directory", "C:\\other")).toBe("deny");
    expect(effectOf(list, "some_future_tool", "x")).toBe("deny");
  });

  it("keeps secrets files unreadable but leaves the example file readable", () => {
    expect(effectOf(list, "read", "project\\.env")).toBe("deny");
    expect(effectOf(list, "read", "project\\prod.env")).toBe("deny");
    expect(effectOf(list, "read", "project\\.env.example")).toBe("allow");
  });

  it("keeps an inline config the caller already set and appends the rules after theirs", () => {
    const content = readOnlyConfigContent(
      JSON.stringify({
        model: "opencode-go/muse-ember-1.1-free",
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
      }),
    );
    const parsed = JSON.parse(content) as { model: string; permissions: Rule[] };
    expect(parsed.model).toBe("opencode-go/muse-ember-1.1-free");
    expect(parsed.permissions[0]).toEqual({ action: "*", resource: "*", effect: "allow" });
    expect(effectOf(parsed.permissions, "shell", "ls")).toBe("deny");
  });

  it("replaces an inline config that is not a JSON object", () => {
    for (const bad of ["", "not json", "[1,2]", "7"]) {
      expect(rules(readOnlyConfigContent(bad))[0]).toEqual({
        action: "*",
        resource: "*",
        effect: "deny",
      });
    }
  });
});
