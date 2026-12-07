import type { ClientFrame } from "@chorus/core";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { FilesTab } from "./FilesTab";

afterEach(cleanup);

type Request = Extract<ClientFrame, { t: "req" }>;

describe("FilesTab", () => {
  it("narrows search when clicking a directory, opens text files with CodeBlock, and resets on project change", async () => {
    const fixture = rpcFixture();
    act(() => fixture.socket().open());
    const requests = (method: string): Request[] =>
      fixture.frames.filter(
        (frame): frame is Request => frame.t === "req" && frame.method === method,
      );

    const view = render(
      <ToastProvider>
        <FilesTab projectId="p1" threadId="t1" client={fixture.client} />
      </ToastProvider>,
    );
    const user = userEvent.setup();

    const search = screen.getByLabelText("Search files") as HTMLInputElement;
    await user.type(search, "api");

    await waitFor(() => expect(requests("files.search")).toHaveLength(1));
    act(() => {
      fixture.socket().receive({
        t: "res",
        id: requests("files.search")[0]!.id,
        ok: true,
        result: [
          { path: "apps/server/src/api", kind: "dir" },
          { path: "apps/server/src/api/wsSession.ts", kind: "file" },
        ],
      });
    });

    // Clicking a directory narrows the query instead of calling files.read.
    await user.click(await screen.findByRole("button", { name: "apps/server/src/api" }));
    expect(search.value).toBe("apps/server/src/api/");
    expect(requests("files.read")).toHaveLength(0);

    await waitFor(() => expect(requests("files.search")).toHaveLength(2));
    act(() => {
      fixture.socket().receive({
        t: "res",
        id: requests("files.search")[1]!.id,
        ok: true,
        result: [{ path: "apps/server/src/api/wsSession.ts", kind: "file" }],
      });
    });

    // Clicking a file calls files.read and renders via CodeBlock with truncated notice.
    await user.click(
      await screen.findByRole("button", { name: "apps/server/src/api/wsSession.ts" }),
    );
    await waitFor(() => expect(requests("files.read")).toHaveLength(1));
    act(() => {
      fixture.socket().receive({
        t: "res",
        id: requests("files.read")[0]!.id,
        ok: true,
        result: { text: "export const ok = true;", truncated: true, binary: false },
      });
    });

    expect(await screen.findByText("export const ok = true;")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
    expect(screen.getByText(/File preview truncated/)).toBeTruthy();

    // Switching project resets query, results, and open preview.
    view.rerender(
      <ToastProvider>
        <FilesTab projectId="p2" threadId="t2" client={fixture.client} />
      </ToastProvider>,
    );
    expect((screen.getByLabelText("Search files") as HTMLInputElement).value).toBe("");
    expect(screen.queryByText("export const ok = true;")).toBeNull();
  });

  it("clears stale search errors on subsequent reads and shows a binary notice", async () => {
    const fixture = rpcFixture();
    act(() => fixture.socket().open());
    const requests = (method: string): Request[] =>
      fixture.frames.filter(
        (frame): frame is Request => frame.t === "req" && frame.method === method,
      );

    render(
      <ToastProvider>
        <FilesTab projectId="p1" threadId={null} client={fixture.client} />
      </ToastProvider>,
    );
    const user = userEvent.setup();

    await user.type(screen.getByLabelText("Search files"), "img");
    await waitFor(() => expect(requests("files.search")).toHaveLength(1));
    act(() => {
      fixture.socket().receive({
        t: "err",
        id: requests("files.search")[0]!.id,
        error: { code: "internal", message: "index offline" },
      });
    });
    expect(await screen.findByRole("alert")).toBeTruthy();

    await user.type(screen.getByLabelText("Search files"), ".png");
    await waitFor(() => expect(requests("files.search")).toHaveLength(2));
    act(() => {
      fixture.socket().receive({
        t: "res",
        id: requests("files.search")[1]!.id,
        ok: true,
        result: [{ path: "assets/img.png", kind: "file" }],
      });
    });
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(await screen.findByRole("button", { name: "assets/img.png" }));
    await waitFor(() => expect(requests("files.read")).toHaveLength(1));
    act(() => {
      fixture.socket().receive({
        t: "res",
        id: requests("files.read")[0]!.id,
        ok: true,
        result: { text: "", truncated: false, binary: true },
      });
    });
    expect(await screen.findByText(/Binary file/)).toBeTruthy();
  });
});
