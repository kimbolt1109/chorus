import type { ClientFrame } from "@chorus/core";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { TerminalTab, type TerminalAdapter, type TerminalFactory } from "./TerminalTab";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Subscription = Extract<ClientFrame, { t: "sub" }>;
type Request = Extract<ClientFrame, { t: "req" }>;

function fakeTerminalFactory() {
  let dataListener: ((data: string) => void) | null = null;
  let size = { cols: 112, rows: 34 };
  const writes: string[] = [];
  const resets = vi.fn();
  const disposed = vi.fn();

  const factory: TerminalFactory = () => {
    const adapter: TerminalAdapter = {
      get cols() {
        return size.cols;
      },
      get rows() {
        return size.rows;
      },
      open() {},
      write(data) {
        writes.push(data);
      },
      reset() {
        resets();
      },
      fit() {
        return size;
      },
      setTheme() {},
      onData(listener) {
        dataListener = listener;
        return () => {
          dataListener = null;
        };
      },
      dispose() {
        disposed();
      },
    };
    return adapter;
  };

  return {
    factory,
    writes,
    resets,
    disposed,
    emitData: (data: string) => dataListener?.(data),
    setSize: (cols: number, rows: number) => {
      size = { cols, rows };
    },
  };
}

describe("TerminalTab", () => {
  it("opens, resizes, forwards keystrokes, writes output chunks, and closes the PTY on unmount", async () => {
    const fixture = rpcFixture();
    act(() => fixture.socket().open());
    const requests = (method: string): Request[] =>
      fixture.frames.filter(
        (frame): frame is Request => frame.t === "req" && frame.method === method,
      );
    const term = fakeTerminalFactory();

    const view = render(
      <ToastProvider>
        <TerminalTab
          projectId="p1"
          threadId="t1"
          client={fixture.client}
          createTerminal={term.factory}
        />
      </ToastProvider>,
    );
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open terminal" }));
    const openReq = requests("terminals.open").at(-1)!;
    expect(openReq.params).toMatchObject({ projectId: "p1", threadId: "t1" });

    act(() => {
      fixture.socket().receive({
        t: "res",
        id: openReq.id,
        ok: true,
        result: { terminalId: "pty-1" },
      });
    });

    await waitFor(() => {
      expect(requests("terminals.resize")).toHaveLength(1);
    });
    expect(requests("terminals.resize")[0]?.params).toEqual({
      terminalId: "pty-1",
      cols: 112,
      rows: 34,
    });

    // Stream replace + append output chunks into xterm adapter
    const sub = fixture.frames.find(
      (frame) => frame.t === "sub" && frame.topic.kind === "terminal",
    );
    expect(sub?.t).toBe("sub");
    if (sub?.t === "sub") {
      act(() => {
        fixture.socket().receive({ t: "out", sub: sub.id, mode: "replace", text: "prompt> " });
        fixture.socket().receive({ t: "out", sub: sub.id, mode: "append", text: "hello\r\n" });
      });
    }
    expect(term.resets).toHaveBeenCalledOnce();
    expect(term.writes).toEqual(["prompt> ", "hello\r\n"]);

    // Forward keystrokes via terminals.input
    act(() => term.emitData("ls\r"));
    expect(requests("terminals.input").at(-1)?.params).toEqual({
      terminalId: "pty-1",
      data: "ls\r",
    });

    // Unmounting MUST call terminals.close so the server PTY is not leaked!
    view.unmount();
    expect(requests("terminals.close").at(-1)?.params).toEqual({ terminalId: "pty-1" });
    expect(term.disposed).toHaveBeenCalledOnce();
  });

  it("shows why the server stopped sending the terminal", async () => {
    const fixture = rpcFixture();
    act(() => fixture.socket().open());
    render(
      <ToastProvider>
        <TerminalTab
          projectId="p1"
          threadId="t1"
          client={fixture.client}
          createTerminal={fakeTerminalFactory().factory}
        />
      </ToastProvider>,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Open terminal" }));
    const opened = fixture.frames.find(
      (frame): frame is Request => frame.t === "req" && frame.method === "terminals.open",
    );
    act(() => {
      fixture
        .socket()
        .receive({ t: "res", id: opened!.id, ok: true, result: { terminalId: "pty-1" } });
    });
    const sub = await waitFor(() => {
      const found = fixture.frames.find((frame): frame is Subscription => frame.t === "sub");
      expect(found).toBeTruthy();
      return found!;
    });

    act(() => {
      fixture.socket().receive({
        t: "subend",
        sub: sub.id,
        reason: "closed",
        message: "This device needs write access to watch terminals",
      });
    });

    expect((await screen.findByRole("alert")).textContent).toContain(
      "This device needs write access to watch terminals",
    );
    expect(screen.getByText("Session ended")).toBeTruthy();
  });

  it("closes the previous PTY when projectId changes and offers Restart without wiping output when session ends", async () => {
    const fixture = rpcFixture();
    act(() => fixture.socket().open());
    const requests = (method: string): Request[] =>
      fixture.frames.filter(
        (frame): frame is Request => frame.t === "req" && frame.method === method,
      );
    const term = fakeTerminalFactory();

    const view = render(
      <ToastProvider>
        <TerminalTab
          projectId="p1"
          threadId="t1"
          client={fixture.client}
          createTerminal={term.factory}
        />
      </ToastProvider>,
    );
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Open terminal" }));
    act(() => {
      fixture.socket().receive({
        t: "res",
        id: requests("terminals.open").at(-1)!.id,
        ok: true,
        result: { terminalId: "pty-a" },
      });
    });

    const sub = await waitFor(() => {
      const found = fixture.frames.find(
        (frame) => frame.t === "sub" && frame.topic.kind === "terminal",
      );
      expect(found).toBeTruthy();
      return found!;
    });

    if (sub.t === "sub") {
      act(() => {
        fixture.socket().receive({ t: "out", sub: sub.id, mode: "append", text: "done\r\n" });
        fixture.socket().receive({ t: "subend", sub: sub.id, reason: "closed" });
      });
    }

    // Keeps scrollback visible and shows inline Session ended + Restart
    expect(await screen.findByText("Session ended")).toBeTruthy();
    expect(screen.getByLabelText("Interactive terminal")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Restart" }));
    expect(requests("terminals.open")).toHaveLength(2);
    act(() => {
      fixture.socket().receive({
        t: "res",
        id: requests("terminals.open").at(-1)!.id,
        ok: true,
        result: { terminalId: "pty-b" },
      });
    });

    // Changing projectId closes the active pty-b immediately
    await screen.findByText("pty-b");
    view.rerender(
      <ToastProvider>
        <TerminalTab
          projectId="p2"
          threadId={null}
          client={fixture.client}
          createTerminal={term.factory}
        />
      </ToastProvider>,
    );
    expect(requests("terminals.close").at(-1)?.params).toEqual({ terminalId: "pty-b" });
  });
});
