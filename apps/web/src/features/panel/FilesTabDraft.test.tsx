import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { closeFileDraft, openFileDraft } from "./fileDraftBus";
import { FilesTab } from "./FilesTab";

afterEach(() => {
  cleanup();
  closeFileDraft();
});

const DRAFT = {
  projectId: "ledgerline",
  path: "docs/adr/026-should-the-event-store-move-to-wal-mode.md",
  text: "# ADR 026: Should the event store move to WAL mode?\n\nStatus: proposed\n",
};

function mountFiles(projectId = "ledgerline") {
  const rig = rpcFixture();
  act(() => rig.socket().open());
  // Strict mode runs every effect twice on mount, as the dev server does.
  render(
    <StrictMode>
      <ToastProvider>
        <FilesTab projectId={projectId} threadId={null} client={rig.client} />
      </ToastProvider>
    </StrictMode>,
  );
  const writes = () =>
    rig.frames.filter((frame) => frame.t === "req" && frame.method === "files.write");
  return { ...rig, writes, user: userEvent.setup() };
}

describe("a drafted file in the Files tab", () => {
  it("opens in the editor, unsaved, and writes nothing until the owner saves", async () => {
    const files = mountFiles();
    act(() => openFileDraft(DRAFT));

    const editor = (await screen.findByLabelText("File editor")) as HTMLTextAreaElement;
    expect(editor.value).toBe(DRAFT.text);
    expect(screen.getByText(DRAFT.path)).toBeTruthy();
    expect(screen.getByText("unsaved")).toBeTruthy();
    expect(screen.getByText("New file, not saved yet")).toBeTruthy();
    expect(files.writes()).toHaveLength(0);
    expect(files.frames.some((frame) => frame.t === "req" && frame.method === "files.read")).toBe(
      false,
    );
  });

  it("writes the new file, and only the new file, when saved, then shows it saved", async () => {
    const files = mountFiles();
    act(() => openFileDraft(DRAFT));
    const editor = (await screen.findByLabelText("File editor")) as HTMLTextAreaElement;
    await files.user.type(editor, "Decided on the call.");
    await files.user.click(screen.getByRole("button", { name: "Save" }));

    const [write] = files.writes();
    expect(write?.t === "req" ? write.params : null).toEqual({
      projectId: "ledgerline",
      path: DRAFT.path,
      text: DRAFT.text + "Decided on the call.",
      expectedMtimeMs: 0,
    });
    act(() => {
      if (write?.t !== "req") throw new Error("No write");
      files
        .socket()
        .receive({ t: "res", id: write.id, ok: true, result: { ok: true, mtimeMs: 42 } });
    });
    await waitFor(() => expect(screen.queryByText("unsaved")).toBeNull());
    expect(screen.queryByLabelText("File editor")).toBeNull();
    expect(files.writes()).toHaveLength(1);
  });

  it("keeps the draft and says so when a file with that name has appeared meanwhile", async () => {
    const files = mountFiles();
    act(() => openFileDraft(DRAFT));
    await screen.findByLabelText("File editor");
    await files.user.click(screen.getByRole("button", { name: "Save" }));
    act(() => {
      const [write] = files.writes();
      if (write?.t !== "req") throw new Error("No write");
      files.socket().receive({
        t: "err",
        id: write.id,
        error: {
          code: "conflict",
          message: "File changed on disk since it was opened. Reload before saving.",
        },
      });
    });
    expect((await screen.findByRole("alert")).textContent).toContain("File changed on disk");
    expect((screen.getByLabelText("File editor") as HTMLTextAreaElement).value).toBe(DRAFT.text);
  });

  it("does not open a draft that belongs to another project", async () => {
    mountFiles("harbor-site");
    act(() => openFileDraft(DRAFT));
    await act(async () => undefined);
    expect(screen.queryByLabelText("File editor")).toBeNull();
    expect(screen.queryByText("unsaved")).toBeNull();
  });
});
