import type { ClientFrame, ProjectFactProposal } from "@chorus/core";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

type Request = Extract<ClientFrame, { t: "req" }>;

/** Draws `ui` against a server whose answers the test gives one by one. */
export function mountFacts(ui: ReactNode) {
  const fixture = rpcFixture();
  const answered = new Set<number>();
  render(
    <RpcProvider client={fixture.client}>
      <ToastProvider>{ui}</ToastProvider>
    </RpcProvider>,
  );
  act(() => fixture.socket().open());

  /** Waits for the next request of this method, answers it and gives its parameters. */
  async function answer(method: string, reply: { result: unknown } | { error: string }) {
    const request = await waitFor(() => {
      const next = fixture.frames.find(
        (frame): frame is Request =>
          frame.t === "req" && frame.method === method && !answered.has(frame.id),
      );
      if (next === undefined) throw new Error(`No open ${method} request`);
      return next;
    });
    answered.add(request.id);
    await act(async () => {
      fixture
        .socket()
        .receive(
          "error" in reply
            ? { t: "err", id: request.id, error: { code: "conflict", message: reply.error } }
            : { t: "res", id: request.id, ok: true, result: reply.result },
        );
      await Promise.resolve();
    });
    return request.params;
  }

  const sent = (method: string): number =>
    fixture.frames.filter((frame) => frame.t === "req" && frame.method === method).length;
  /** Loses the connection; the client makes a new one by itself after a moment. */
  const drop = (): void => {
    act(() => fixture.socket().close(1006));
  };
  const reconnect = async (): Promise<void> => {
    await waitFor(
      () => {
        act(() => fixture.socket().open());
        if (fixture.client.state !== "open") throw new Error("Still offline");
      },
      { timeout: 5_000 },
    );
  };
  return { user: userEvent.setup(), answer, sent, drop, reconnect };
}

export const buttonNamed = (name: string): HTMLButtonElement =>
  screen.getByRole<HTMLButtonElement>("button", { name });

export function factProposal(
  line: string,
  more: Partial<ProjectFactProposal> = {},
): ProjectFactProposal {
  return {
    file: "CLAUDE.md",
    fileExists: true,
    firstLine: 7,
    lines: [
      { kind: "same", text: "## Project facts" },
      { kind: "added", text: `- ${line} (2026-12-27)` },
    ],
    note: null,
    revision: `revision of ${line}`,
    ...more,
  };
}
