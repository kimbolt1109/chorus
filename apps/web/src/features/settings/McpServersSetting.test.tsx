import {
  DEFAULT_PREFERENCES,
  type ClientFrame,
  type McpServerView,
  type Preferences,
} from "@chorus/core";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcProvider } from "@/features/sync/RpcProvider";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { McpServersSetting } from "./McpServersSetting";

type Request = Extract<ClientFrame, { t: "req" }>;

const SERVERS: McpServerView[] = [
  {
    id: "user:notes",
    name: "notes",
    scope: "user",
    project: null,
    mode: "private",
    canShare: true,
    directReason: null,
  },
  {
    id: "project:C:/shop:db",
    name: "db",
    scope: "project",
    project: "C:/shop",
    mode: "private",
    canShare: false,
    directReason: null,
  },
  {
    id: "user:files",
    name: "files",
    scope: "user",
    project: null,
    mode: "direct",
    canShare: true,
    directReason: "It asks Claude Code for the project folder.",
  },
];

async function mountSetting(
  servers: McpServerView[] | null,
  changes: Partial<Preferences> = {},
  busy = false,
) {
  const rig = rpcFixture();
  const onSave = vi.fn(() => Promise.resolve(true));
  render(
    <RpcProvider client={rig.client}>
      <McpServersSetting
        preferences={{ ...DEFAULT_PREFERENCES, ...changes }}
        busy={busy}
        onSave={onSave}
      />
    </RpcProvider>,
  );
  await act(async () => rig.socket().open());
  const list = rig.frames.findLast(
    (frame): frame is Request => frame.t === "req" && frame.method === "mcpServers.list",
  );
  await act(async () => {
    if (list === undefined) return;
    rig
      .socket()
      .receive(
        servers === null
          ? { t: "err", id: list.id, error: { code: "internal", message: "The disk is full." } }
          : { t: "res", id: list.id, ok: true, result: { servers } },
      );
  });
  return { onSave, asked: list !== undefined, user: userEvent.setup() };
}

afterEach(() => cleanup());

describe("McpServersSetting", () => {
  it("turns the late start off, and then has no list to show", async () => {
    const { onSave, user } = await mountSetting(SERVERS);
    await user.click(
      screen.getByRole("switch", { name: /Start MCP servers only when they are used/ }),
    );
    expect(onSave).toHaveBeenCalledWith({ startMcpWhenUsed: false }, expect.any(String));

    cleanup();
    const off = await mountSetting(SERVERS, { startMcpWhenUsed: false });
    expect(off.asked).toBe(false);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("saves the way one server is started, and keeps the choices for the others", async () => {
    const { onSave, user } = await mountSetting(SERVERS, {
      mcpServerModes: { "user:other": "direct" },
    });
    await user.selectOptions(screen.getByRole("combobox", { name: /notes/ }), "shared");
    expect(onSave).toHaveBeenCalledWith(
      { mcpServerModes: { "user:other": "direct", "user:notes": "shared" } },
      expect.any(String),
    );
  });

  it("offers sharing only where a server is not tied to a project", async () => {
    await mountSetting(SERVERS);
    const choices = (name: RegExp) =>
      within(screen.getByRole("combobox", { name })).getAllByRole("option").length;
    expect(choices(/notes/)).toBe(3);
    expect(choices(/db/)).toBe(2);
    expect(screen.getByText(/C:\/shop/)).toBeTruthy();
  });

  it("says why Claude Code has to start a server, and offers no choice", async () => {
    await mountSetting(SERVERS);
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: /files/ });
    expect(select.disabled).toBe(true);
    expect(select.value).toBe("direct");
    expect(screen.getByText(/It asks Claude Code for the project folder\./)).toBeTruthy();
  });

  it("explains an empty list, and an error", async () => {
    await mountSetting([]);
    expect(screen.getByText(/appears here after/)).toBeTruthy();
    cleanup();
    await mountSetting(null);
    expect(screen.getByRole("alert").textContent).toContain("The disk is full.");
  });
});
