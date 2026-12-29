import { describe, expect, it } from "vitest";

import { TurnItemSchema } from "./turnItems.js";

describe("TurnItemSchema", () => {
  it("keeps the reason an edit failed and marks a diff that was cut", () => {
    const item = {
      id: "edit-1",
      status: "failed",
      type: "file_change",
      changes: [{ path: "src/a.ts", kind: "modify", diff: "@@ -1 +1 @@", diffTruncated: true }],
      failure: "String to replace not found",
    };

    expect(TurnItemSchema.parse(item)).toEqual(item);
  });

  it("marks a tool result that was cut", () => {
    const item = {
      id: "read-1",
      status: "completed",
      type: "tool_call",
      toolName: "Read",
      kind: "read",
      title: "src/a.ts",
      resultPreview: "first lines",
      resultTruncated: true,
    };

    expect(TurnItemSchema.parse(item)).toEqual(item);
  });

  it("still reads items stored before these fields existed", () => {
    const edit = { id: "e", status: "completed", type: "file_change", changes: [] };
    const read = {
      id: "r",
      status: "completed",
      type: "tool_call",
      toolName: "Read",
      kind: "read",
      title: "Read",
    };

    expect(TurnItemSchema.parse(edit)).toEqual(edit);
    expect(TurnItemSchema.parse(read)).toEqual(read);
  });
});
