import { posix, win32 } from "node:path";

import type { TurnItem } from "@chorus/core";
import { z } from "zod";

type Changes = Extract<TurnItem, { type: "file_change" }>["changes"];

const changeArray = z.array(
  z.object({
    path: z.string(),
    kind: z.object({ type: z.string(), move_path: z.string().nullish() }),
    diff: z.string().optional(),
  }),
);

export function patchChanges(value: unknown): Changes | undefined {
  return changeArray.safeParse(value).data?.flatMap<Changes[number]>(({ path, kind, diff }) => {
    switch (kind.type) {
      case "add":
      case "delete":
        return [{ path, kind: kind.type, diff }];
      case "update":
        return kind.move_path == null
          ? [{ path, kind: "modify", diff }]
          : [{ path, kind: "rename", diff, movePath: kind.move_path }];
      default:
        return [];
    }
  });
}

const fileHeaders =
  /^(?:diff --git [^\n]*\n(?:(?:index|new file mode|deleted file mode) [^\n]*\n)*)?--- [^\n]*\n\+\+\+ [^\n]*\n/;
const hunkHeader = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;

export function unifiedApprovalDiff(changes: Changes, cwd?: string): string | undefined {
  const patches = changes.flatMap((change) => {
    if (change.diff === undefined) return [];
    const source = relativeInsideCwd(change.path, cwd);
    const target = change.movePath === undefined ? source : relativeInsideCwd(change.movePath, cwd);
    const before = change.kind === "add" ? "/dev/null" : patchPath("a", source);
    const after = change.kind === "delete" ? "/dev/null" : patchPath("b", target);
    const headers = `--- ${before}\n+++ ${after}\n`;
    if (change.diff === "" && (change.kind === "add" || change.kind === "delete")) {
      const mode = change.kind === "add" ? "new file mode" : "deleted file mode";
      const from = patchPath("a", source);
      const to = patchPath("b", target);
      return [`diff --git ${from} ${to}\n${mode} 100644\n${headers}`];
    }
    const suppliedHunks = change.kind === "add" ? "" : change.diff.replace(fileHeaders, "");
    const body =
      change.kind === "add" || (change.kind === "delete" && !hunkHeader.test(suppliedHunks))
        ? wholeFileHunk(change.diff, change.kind)
        : suppliedHunks;
    const newline = body === "" || body.endsWith("\n") ? "" : "\n";
    return [`${headers}${body}${newline}`];
  });
  return patches.length === 0 ? undefined : patches.join("");
}

function relativeInsideCwd(path: string, cwd: string | undefined): string {
  if (cwd === undefined) return path;
  const paths = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(cwd) ? win32 : posix;
  if (!paths.isAbsolute(cwd) || !paths.isAbsolute(path)) return path;
  const relative = paths.relative(cwd, path);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(".." + paths.sep) ||
    paths.isAbsolute(relative)
  )
    return path;
  return relative;
}

function patchPath(side: "a" | "b", path: string): string {
  const name = `${side}/${path.replaceAll("\\", "/")}`;
  return /[\r\n\t"]/.test(name) ? JSON.stringify(name) : name;
}

function wholeFileHunk(content: string, kind: "add" | "delete"): string {
  const lines = content.split("\n");
  const endsWithNewline = content.endsWith("\n");
  if (endsWithNewline) lines.pop();
  const added = kind === "add";
  const header = added ? `@@ -0,0 +1,${lines.length} @@` : `@@ -1,${lines.length} +0,0 @@`;
  const body = lines.map((line) => `${added ? "+" : "-"}${line}`).join("\n");
  const marker = endsWithNewline ? "" : "\\ No newline at end of file\n";
  return `${header}\n${body}\n${marker}`;
}
