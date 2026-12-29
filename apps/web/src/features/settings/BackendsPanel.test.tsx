import type { BackendCliOverview, BackendView } from "@chorus/core";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { RpcProvider } from "@/features/sync/RpcProvider";
import { ToastProvider } from "@/ui/overlays/ToastProvider";

import { BackendsPanel } from "./BackendsPanel";

type Handler = (params: Record<string, unknown>) => unknown;

/** A stand-in client that records each call and answers it from a handler table. */
function fakeRpc(handlers: Record<string, Handler>) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const client = {
    state: "open",
    onStateChange: () => () => undefined,
    subscribe: () => () => undefined,
    setToken: () => undefined,
    close: () => undefined,
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const handler = handlers[method];
      if (handler === undefined) throw new Error(`No handler for ${method}`);
      return handler(params);
    },
  };
  return { client: client as unknown as RpcClient, calls };
}

function view(overrides: Partial<BackendView> & Pick<BackendView, "id" | "name">): BackendView {
  return {
    cli: "claude",
    baseUrl: "https://api.z.ai/api/anthropic",
    modelName: "glm-5.2",
    maxContextLength: 200_000,
    authTokenMasked: "sk-••••••demo",
    hasAuthToken: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function overview(
  overrides: Partial<BackendCliOverview> & Pick<BackendCliOverview, "cli" | "displayName">,
): BackendCliOverview {
  return {
    installed: true,
    version: "2.1.37",
    configPath: "~/.claude/settings.json",
    auth: {
      loggedIn: true,
      accountLabel: "mira@ledgerline.dev",
      planLabel: "Max 5x",
      method: null,
    },
    everywhere: { mode: "official", backendId: null },
    activeSummary: "Your account. Uriel has written nothing to its settings file.",
    externalOverride: null,
    envConflicts: [],
    backends: [],
    ...overrides,
  };
}

const CLAUDE = overview({
  cli: "claude",
  displayName: "Claude Code",
  backends: [view({ id: "glm", name: "GLM 5.2 on Z.ai", claudeAuthMode: "api_key" })],
});

const CODEX = overview({
  cli: "codex",
  displayName: "Codex",
  version: "0.84.0",
  configPath: "~/.codex/config.toml",
  auth: { loggedIn: true, accountLabel: null, planLabel: "ChatGPT Plus", method: null },
  everywhere: { mode: "custom", backendId: "azure" },
  activeSummary: "Azure OpenAI gateway. Its token is written in the settings file.",
  backends: [
    view({ id: "azure", cli: "codex", name: "Azure OpenAI gateway", codexWireApi: "responses" }),
    view({ id: "openrouter", cli: "codex", name: "OpenRouter", codexWireApi: "chat" }),
  ],
});

function renderPanel(overviews: BackendCliOverview[], handlers: Record<string, Handler> = {}) {
  const rpc = fakeRpc(handlers);
  const reload = vi.fn(async () => undefined);
  render(
    <RpcProvider client={rpc.client}>
      <ToastProvider>
        <BackendsPanel overviews={overviews} error={null} reload={reload} />
      </ToastProvider>
    </RpcProvider>,
  );
  return { ...rpc, reload, user: userEvent.setup() };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("BackendsPanel", () => {
  it("shows each tool's state and only the masked token of a backend", () => {
    renderPanel([CLAUDE, CODEX]);
    const claude = screen.getByRole("region", { name: "Claude Code" });
    expect(within(claude).getByText("Signed in")).toBeTruthy();
    expect(within(claude).getByText("Account")).toBeTruthy();
    expect(within(claude).getByText("mira@ledgerline.dev · Max 5x")).toBeTruthy();
    expect(within(claude).getAllByText("sk-••••••demo").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain("sk-demo-not-a-real-token");
  });

  it("marks the backend in use everywhere and offers Use everywhere only for the others", () => {
    renderPanel([CODEX]);
    const codex = screen.getByRole("region", { name: "Codex" });
    expect(within(codex).getByText("In use everywhere")).toBeTruthy();
    expect(within(codex).getAllByRole("button", { name: "Use everywhere" })).toHaveLength(1);
  });

  it("reveals the token for 20 seconds and then drops it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = renderPanel([CLAUDE], {
      "backends.reveal": () => ({ authToken: "sk-demo-not-a-real-token" }),
    });
    await user.click(screen.getByRole("button", { name: "Reveal the token" }));
    expect(await screen.findByText("sk-demo-not-a-real-token")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    await waitFor(() => expect(screen.queryByText("sk-demo-not-a-real-token")).toBeNull());
    expect(screen.getByText("sk-••••••demo")).toBeTruthy();
  });

  it("runs a connection test and shows the result chip", async () => {
    const { user, calls } = renderPanel([CLAUDE], {
      "backends.test": () => ({
        ok: true,
        statusCode: 200,
        latencyMs: 212,
        endpointTested: "api.z.ai",
        message: "Reachable",
      }),
    });
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText("Reachable, token accepted · 212 ms")).toBeTruthy();
    expect(calls.find((call) => call.method === "backends.test")?.params).toEqual({ id: "glm" });
  });

  it("deletes a backend only after the inline confirm", async () => {
    const { user, calls, reload } = renderPanel([CLAUDE], {
      "backends.remove": () => ({}),
    });
    await user.click(screen.getByRole("button", { name: "Delete GLM 5.2 on Z.ai" }));
    expect(calls.some((call) => call.method === "backends.remove")).toBe(false);

    const confirm = screen.getByRole("group", { name: "Delete GLM 5.2 on Z.ai?" });
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === "backends.remove")?.params).toEqual({
        id: "glm",
      }),
    );
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it("says when going back kept another provider, and offers it again", async () => {
    const { user } = renderPanel([CODEX], {
      "backends.useEverywhere": () => ({
        ...CODEX,
        everywhere: { mode: "official", backendId: null },
        previousSetupSaved: true,
      }),
    });

    await user.click(screen.getByRole("button", { name: "Restore previous setup" }));

    expect(await screen.findByText("Codex keeps the provider in its settings file")).toBeTruthy();
    expect(screen.queryByText("Codex is back on its previous setup")).toBeNull();
  });

  it("offers Restore previous setup while one is saved, and not otherwise", () => {
    renderPanel([CLAUDE, { ...CODEX, everywhere: CLAUDE.everywhere, previousSetupSaved: true }]);
    const button = { name: "Restore previous setup" };

    expect(
      within(screen.getByRole("region", { name: "Codex" })).getByRole("button", button),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Claude Code" })).queryByRole("button", button),
    ).toBeNull();
  });

  it("sends Use everywhere with the chosen backend", async () => {
    const { user, calls } = renderPanel([CODEX], {
      "backends.useEverywhere": () => CODEX,
    });
    const codex = screen.getByRole("region", { name: "Codex" });
    const openrouterRow = within(codex)
      .getByRole("button", { name: "Edit OpenRouter" })
      .closest(".set-backend") as HTMLElement;
    await user.click(within(openrouterRow).getByRole("button", { name: "Use everywhere" }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === "backends.useEverywhere")?.params).toEqual({
        cli: "codex",
        backendId: "openrouter",
      }),
    );
  });
});
