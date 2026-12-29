import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  addComposerReference,
  formatReference,
  formatReferencesForMessage,
  referenceLabel,
  removeComposerReference,
  removeSentReferences,
  useComposerReferences,
  type ComposerReference,
} from "./composerDraftBus";

afterEach(cleanup);

const DIFF_REFERENCE = {
  kind: "diff_comment" as const,
  file: "src/app.ts",
  line: 42,
  side: "new" as const,
  snippet: "const limit = 10;",
  comment: "Use the shared constant",
};

const FILE_REFERENCE = {
  kind: "file_comment" as const,
  file: "README.md",
  line: 3,
  snippet: "# Project",
  comment: "Explain how to run the checks",
};

const PREVIEW_REFERENCE = {
  kind: "preview_annotation" as const,
  url: "http://127.0.0.1:5173/",
  viewport: "Phone 390×844",
  selector: "#hero",
  note: "The heading wraps on a phone",
};

describe("composerDraftBus", () => {
  it("attaches references to one thread and leaves other threads empty", () => {
    const a = renderHook(() => useComposerReferences("thread-a"));
    const b = renderHook(() => useComposerReferences("thread-b"));

    act(() => addComposerReference("thread-a", DIFF_REFERENCE));
    act(() => addComposerReference("thread-a", FILE_REFERENCE));
    act(() => addComposerReference("thread-b", PREVIEW_REFERENCE));

    expect(a.result.current).toHaveLength(2);
    expect(b.result.current).toHaveLength(1);
    expect(b.result.current[0]?.kind).toBe("preview_annotation");

    act(() => removeSentReferences("thread-a", a.result.current));
    act(() => removeSentReferences("thread-b", b.result.current));
    expect(a.result.current).toHaveLength(0);
  });

  it("keeps a chip that was added after the message went out", () => {
    const thread = renderHook(() => useComposerReferences("thread-sent"));
    act(() => addComposerReference("thread-sent", DIFF_REFERENCE));
    const sent = thread.result.current;
    act(() => addComposerReference("thread-sent", FILE_REFERENCE));

    act(() => removeSentReferences("thread-sent", sent));
    expect(thread.result.current.map(({ kind }) => kind)).toEqual(["file_comment"]);
    act(() => removeSentReferences("thread-sent", thread.result.current));
  });

  it("removes one chip and ignores an unknown id", () => {
    const thread = renderHook(() => useComposerReferences("thread-remove"));
    act(() => addComposerReference("thread-remove", DIFF_REFERENCE));
    act(() => addComposerReference("thread-remove", FILE_REFERENCE));
    const first = thread.result.current[0];
    if (first === undefined) throw new Error("the first reference was not attached");

    act(() => removeComposerReference("thread-remove", "reference-unknown"));
    expect(thread.result.current).toHaveLength(2);

    act(() => removeComposerReference("thread-remove", first.id));
    expect(thread.result.current).toHaveLength(1);
    expect(thread.result.current[0]?.kind).toBe("file_comment");
    act(() => removeSentReferences("thread-remove", thread.result.current));
  });

  it("labels a reference by its anchored location, never by the note", () => {
    expect(referenceLabel({ ...DIFF_REFERENCE, id: "reference-1" })).toBe("src/app.ts:42");
    expect(referenceLabel({ ...PREVIEW_REFERENCE, id: "reference-2" })).toBe(
      "http://127.0.0.1:5173/ #hero",
    );
  });

  it("formats a diff comment as a quoted block with the snippet and the note", () => {
    const message = formatReferencesForMessage([{ ...DIFF_REFERENCE, id: "reference-1" }], "");

    expect(message).toBe(
      [
        "> Review comment on `src/app.ts:42` (new side):",
        ">",
        "> ```diff",
        "> const limit = 10;",
        "> ```",
        ">",
        "> Use the shared constant",
      ].join("\n"),
    );
  });

  it("formats a file comment and a preview annotation and keeps the typed text last", () => {
    const references: ComposerReference[] = [
      { ...FILE_REFERENCE, id: "reference-1" },
      { ...PREVIEW_REFERENCE, id: "reference-2" },
    ];
    const message = formatReferencesForMessage(references, "Also check the spacing");

    expect(message).toContain("> Review comment on `README.md:3`:");
    expect(message).toContain("> # Project");
    expect(message).toContain(
      "> Preview annotation on `http://127.0.0.1:5173/` (Phone 390×844) at `#hero`:",
    );
    expect(message.endsWith("\n\nAlso check the spacing")).toBe(true);
    expect(formatReference({ ...PREVIEW_REFERENCE, id: "reference-2", selector: "  " })).toBe(
      [
        "> Preview annotation on `http://127.0.0.1:5173/` (Phone 390×844):",
        ">",
        "> The heading wraps on a phone",
      ].join("\n"),
    );
  });

  it("returns the typed text unchanged when no reference is attached", () => {
    expect(formatReferencesForMessage([], "Just this")).toBe("Just this");
    expect(formatReferencesForMessage([], "   ")).toBe("   ");
  });
});
