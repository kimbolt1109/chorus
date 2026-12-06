import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { TeamRunLink } from "./TeamRunLink";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("renders a completed run from the shell without opening its team subscription", () => {
  vi.useFakeTimers();
  const { client, socket, frames } = rpcFixture();
  const run = createDemoData().teams[0]?.run;
  if (!run) throw new Error("No demo team");
  socket().open();
  try {
    render(
      <RpcProvider client={client}>
        <TeamRunLink
          run={{ ...run, status: "completed" }}
          providers={new Map()}
          current={false}
          now={Date.now()}
        />
      </RpcProvider>,
    );
    expect(screen.getByRole("link", { name: /Completed/ })).toBeTruthy();
    expect(frames).toEqual([]);
  } finally {
    cleanup();
    client.close();
    vi.clearAllTimers();
  }
});
