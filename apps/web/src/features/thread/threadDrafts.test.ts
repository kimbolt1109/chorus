import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  messageIdFor,
  readDraftText,
  removeFromDraft,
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
    restoreDraft("a", {
      text: "the unsent message",
      attachments: [NOTES],
      id: "id-1",
      body: "the unsent message",
    });

    expect(readDraftText("a")).toBe("the unsent message\n\na later thought");
    expect(renderHook(() => useDraftFiles("a")).result.current.attachments).toEqual([NOTES]);
  });

  describe("the id of a message that was put back", () => {
    const putBack = () =>
      restoreDraft("a", {
        text: "deploy it",
        attachments: [NOTES],
        id: "id-1",
        body: "a comment, deploy it",
      });

    it("is kept for the same message, also after the page was loaded again", async () => {
      putBack();
      expect(messageIdFor("a", "a comment, deploy it", [NOTES])).toBe("id-1");
      expect(messageIdFor("b", "a comment, deploy it", [NOTES])).not.toBe("id-1");

      vi.resetModules();
      const reloaded = await import("./threadDrafts");
      expect(reloaded.messageIdFor("a", "a comment, deploy it", [NOTES])).toBe("id-1");
    });

    it("is another one for another text or other files", () => {
      putBack();
      expect(messageIdFor("a", "deploy it", [NOTES])).not.toBe("id-1");
      expect(messageIdFor("a", "a comment, deploy it", [])).not.toBe("id-1");
    });

    it("goes when the owner writes in the box, even the same words", () => {
      putBack();
      writeDraftText("a", "");
      writeDraftText("a", "deploy it");
      expect(messageIdFor("a", "a comment, deploy it", [NOTES])).not.toBe("id-1");
    });

    it("is new for every other message, without the browser's help on a plain-http page", () => {
      vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
        throw new TypeError("crypto.randomUUID is not a function");
      });
      const ids = [messageIdFor("a", "go on", []), messageIdFor("a", "go on", [])];
      expect(new Set(ids).size).toBe(2);
      for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
    });
  });

  it.each([
    ["nothing else", "run the checks", ""],
    ["a text behind it", "run the checks\n\nand the linter", "and the linter"],
    ["a text in front of it", "Tidy up first. run the checks", "Tidy up first."],
    ["a comma behind it", "run the checks, then stop", ", then stop"],
    ["a changed text", "run the unit checks", "run the unit checks"],
    ["a longer word at its end", "run the checksums", "run the checksums"],
    ["nothing at all", "", ""],
  ])("takes out only the text that has gone: a draft with %s", (_name, draft, left) => {
    writeDraftText("a", draft);
    removeFromDraft("a", "run the checks");

    expect(readDraftText("a")).toBe(left);
  });
});
