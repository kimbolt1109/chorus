import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  readDraftText,
  restoreDraft,
  updateDraftFiles,
  useDraftFiles,
  useDraftText,
  writeDraftText,
  type DraftAttachment,
} from "./threadDrafts";

const NOTES: DraftAttachment = {
  attachment: {
    id: "att-1",
    kind: "file",
    name: "notes.txt",
    mime: "text/plain",
    path: "C:/uploads/att-1",
    bytes: 12,
  },
};

afterEach(() => {
  cleanup();
  for (const threadId of ["a", "b"]) {
    writeDraftText(threadId, "");
    updateDraftFiles(threadId, () => ({ attachments: [], uploading: 0 }));
  }
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("thread drafts", () => {
  it("keeps one text per thread and tells the open composer about a change", () => {
    const { result } = renderHook(() => useDraftText("a"));
    act(() => {
      writeDraftText("a", "half a thought");
      writeDraftText("b", "another one");
    });

    expect(result.current).toBe("half a thought");
    expect(readDraftText("b")).toBe("another one");
  });

  it("still has the text after the page is loaded again", async () => {
    writeDraftText("a", "written before the reload");
    vi.resetModules();
    const reloaded = await import("./threadDrafts");

    expect(reloaded.readDraftText("a")).toBe("written before the reload");
  });

  it("leaves nothing in the browser once a draft is empty", () => {
    writeDraftText("a", "x");
    writeDraftText("a", "");

    expect(sessionStorage).toHaveLength(0);
  });

  it("keeps the text in memory when the browser refuses to store it", () => {
    writeDraftText("a", "short");
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    writeDraftText("a", "too long to store");
    expect(readDraftText("a")).toBe("too long to store");

    refuse.mockRestore();
    writeDraftText("a", "short again");
    expect(readDraftText("a")).toBe("short again");
  });

  it("keeps attached files per thread", () => {
    const { result } = renderHook(() => useDraftFiles("a"));
    act(() => updateDraftFiles("a", (files) => ({ ...files, attachments: [NOTES] })));

    expect(result.current.attachments).toEqual([NOTES]);
    expect(renderHook(() => useDraftFiles("b")).result.current.attachments).toEqual([]);
  });

  it("puts an unsent message back in front of anything written since", () => {
    writeDraftText("a", "a later thought");
    restoreDraft("a", { text: "the unsent message", attachments: [NOTES] });

    expect(readDraftText("a")).toBe("the unsent message\n\na later thought");
    expect(renderHook(() => useDraftFiles("a")).result.current.attachments).toEqual([NOTES]);
  });
});
