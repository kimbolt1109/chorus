import type { ClientFrame, LocalPreviewSession } from "@chorus/core";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { PreviewTab } from "./PreviewTab";

type Request = Extract<ClientFrame, { t: "req" }>;

const SESSION: LocalPreviewSession = {
  id: "preview-1",
  targetOrigin: "http://127.0.0.1:5173",
  initialPath: "/",
  proxyBaseUrl: "/api/preview/preview-1/",
  previewOrigin: "http://127.0.0.1:4010",
  grant: "grant-1",
  createdAt: "2026-12-08T10:00:00.000Z",
};

function pageOn(url: string) {
  (window as unknown as { happyDOM: { setURL(value: string): void } }).happyDOM.setURL(url);
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 200 })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  pageOn("http://localhost:3000/");
});

function mount() {
  const fixture = rpcFixture();
  const view = render(
    <ToastProvider>
      <PreviewTab threadId={null} client={fixture.client} active />
    </ToastProvider>,
  );
  act(() => fixture.socket().open());
  const requests = (method: string): Request[] =>
    fixture.frames.filter(
      (frame): frame is Request => frame.t === "req" && frame.method === method,
    );
  const answer = (method: string, result: unknown) => {
    const request = requests(method).at(-1);
    if (request === undefined) throw new Error(`${method} was not requested`);
    act(() => fixture.socket().receive({ t: "res", id: request.id, ok: true, result }));
  };
  return { ...fixture, ...view, requests, answer };
}

async function openPreview(rig: ReturnType<typeof mount>, session: LocalPreviewSession) {
  await waitFor(() => expect(rig.requests("preview.listLocalServers")).toHaveLength(1));
  rig.answer("preview.listLocalServers", []);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await waitFor(() => expect(rig.requests("preview.open")).toHaveLength(1));
  rig.answer("preview.open", session);
  return screen.findByTitle<HTMLIFrameElement>("Local preview");
}

describe("PreviewTab frame isolation", () => {
  it("uses the dedicated origin with allow-same-origin when the UI is on the same loopback host", async () => {
    pageOn("http://127.0.0.1:5173/");
    const rig = mount();
    const frame = await openPreview(rig, SESSION);

    expect(frame.getAttribute("src")).toBe(
      "http://127.0.0.1:4010/api/preview/preview-1/_auth?grant=grant-1",
    );
    expect(frame.getAttribute("sandbox")?.split(" ")).toContain("allow-same-origin");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("falls back to the main-origin proxy without allow-same-origin when the UI is on localhost", async () => {
    pageOn("http://localhost:5173/");
    const rig = mount();
    const frame = await openPreview(rig, SESSION);

    expect(frame.getAttribute("src")).toBe("/api/preview/preview-1/");
    expect(frame.getAttribute("sandbox")?.split(" ")).not.toContain("allow-same-origin");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe("/api/preview/preview-1/");
  });

  it("falls back for an IPv6 loopback page as well", async () => {
    pageOn("http://[::1]:5173/");
    const rig = mount();
    const frame = await openPreview(rig, SESSION);

    expect(frame.getAttribute("src")).toBe("/api/preview/preview-1/");
    expect(frame.getAttribute("sandbox")?.split(" ")).not.toContain("allow-same-origin");
  });
});

describe("PreviewTab session cleanup", () => {
  it("closes the open session when the tab unmounts", async () => {
    pageOn("http://localhost:5173/");
    const rig = mount();
    await openPreview(rig, SESSION);
    expect(rig.requests("preview.close")).toHaveLength(0);

    rig.unmount();

    await waitFor(() => expect(rig.requests("preview.close")).toHaveLength(1));
    expect(rig.requests("preview.close")[0]?.params).toEqual({ sessionId: "preview-1" });
  });

  it("closes the replaced session when a new one is opened, and only that one on unmount", async () => {
    pageOn("http://localhost:5173/");
    const rig = mount();
    await openPreview(rig, SESSION);

    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(rig.requests("preview.open")).toHaveLength(2));
    rig.answer("preview.open", { ...SESSION, id: "preview-2" });
    await waitFor(() => expect(rig.requests("preview.close")).toHaveLength(1));
    expect(rig.requests("preview.close")[0]?.params).toEqual({ sessionId: "preview-1" });

    rig.unmount();
    await waitFor(() => expect(rig.requests("preview.close")).toHaveLength(2));
    expect(rig.requests("preview.close")[1]?.params).toEqual({ sessionId: "preview-2" });
  });

  it("does not ask the server to close anything when no preview was opened", async () => {
    const rig = mount();
    await waitFor(() => expect(rig.requests("preview.listLocalServers")).toHaveLength(1));
    rig.unmount();
    expect(rig.requests("preview.close")).toHaveLength(0);
  });
});
