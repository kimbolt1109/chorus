import { act, cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { rpcFixture } from "@/lib/rpc/rpc.fixtures";

import { App, createAppClient } from "./App";

const clients: RpcClient[] = [];

export function mount(client: RpcClient) {
  clients.push(client);
  render(<App client={client} />);
}

export function demo(path = "/?demo") {
  history.replaceState(null, "", path);
  mount(createAppClient());
  return userEvent.setup();
}

export function mountWithShell() {
  const fixture = rpcFixture();
  const { shell } = createDemoData();
  mount(fixture.client);
  act(() => {
    fixture.socket().open();
    const followed = fixture.frames.findLast(
      (frame) => frame.t === "sub" && frame.topic.kind === "shell",
    );
    if (followed?.t !== "sub") throw new Error("Nothing has subscribed to the shell");
    const sub = followed.id;
    fixture.socket().receive({ t: "snap", sub, seq: 1, data: shell });
    fixture.socket().receive({ t: "sync", sub, seq: 1 });
  });
  return { ...fixture, shell, user: userEvent.setup() };
}

export function resetApp() {
  cleanup();
  clients.splice(0).forEach((client) => client.close());
  history.replaceState(null, "", "/");
  localStorage.clear();
  document.documentElement.dataset.theme = "dark";
  vi.restoreAllMocks();
}

export function mockDisplayMode({ compact = false, standalone = false } = {}) {
  vi.spyOn(window, "matchMedia").mockImplementation((media) =>
    Object.assign(new EventTarget(), {
      matches: media === "(display-mode: standalone)" ? standalone : compact,
      media,
      onchange: null,
      addListener() {},
      removeListener() {},
    }),
  );
}
