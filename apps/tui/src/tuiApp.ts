import { emitKeypressEvents, type Key } from "node:readline";

import {
  OrchestrationTopologySnapshotSchema,
  type CouncilFormat,
  type OrchestrationTopologySnapshot,
} from "@chorus/core";

import type { StartedServer } from "@/bootstrap/serverProcess.js";
import type { UrielClient } from "@/client/urielClient.js";
import type { TuiConfig } from "@/config.js";
import { attachTui, type AttachTuiOptions, type AttachTuiResult } from "@/terminalAttach.js";
import { createStreamSync, resolveApprovalAction } from "@/topicSync.js";
import { enterAltScreen, leaveAltScreen, SCREEN_CLEAR } from "@/ui/ansi.js";
import { activeTabItemCount, deriveApprovalItems, deriveConnectorList } from "@/ui/projections.js";
import { renderScreen } from "@/ui/views.js";
import { createInitialTuiState, TUI_TABS, type TuiState } from "@/ui/viewState.js";

export type { AttachTuiOptions, AttachTuiResult };
export { attachTui };

export interface KeyStroke {
  readonly name?: string;
  readonly sequence?: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

export interface KeyActionResult {
  readonly quit: boolean;
  readonly rendered: string;
}

export interface TuiAppDeps {
  readonly config: TuiConfig;
  readonly client: UrielClient;
  readonly stdin?: NodeJS.ReadStream;
  readonly stdout?: NodeJS.WriteStream;
  readonly attachFn?: typeof attachTui;
  readonly renderWidth?: number;
  /** Set when this process started or joined the server: tells when that server is gone. */
  readonly onServerLost?: StartedServer["onLost"];
}

export interface TuiApp {
  getState(): TuiState;
  render(): string;
  subscribeState(listener: (state: TuiState) => void): () => void;
  handleKey(input: string | KeyStroke): Promise<KeyActionResult>;
  refresh(): Promise<void>;
  submitCouncilPrompt(prompt: string, format?: CouncilFormat, groupId?: string): Promise<void>;
  start(): Promise<void>;
  run(): Promise<void>;
  stop(): void;
}

function normalizeKey(input: string | KeyStroke): KeyStroke {
  if (typeof input !== "string") return input;
  if (input === "\x03") return { name: "c", sequence: input, ctrl: true };
  if (input === "\r" || input === "\n") return { name: "return", sequence: input };
  if (input === "\x1b") return { name: "escape", sequence: input };
  if (input === "\x7f" || input === "\b") return { name: "backspace", sequence: input };
  if (input === "\x1b[A") return { name: "up", sequence: input };
  if (input === "\x1b[B") return { name: "down", sequence: input };
  return { name: input.length === 1 ? input : undefined, sequence: input };
}

function modelForFormat(format: CouncilFormat): string {
  switch (format) {
    case "quick_poll":
      return "uriel/quick-poll";
    case "council":
      return "uriel/council";
    case "debate":
      return "uriel/debate";
    case "fugu":
      return "uriel/fugu";
  }
}

/**
 * Reads GrokBot's layers, or null when the server cannot say: not connected, the call failed, or the
 * answer is not a topology (an older server). The Team view then falls back to the shell it holds.
 */
async function readTopology(client: UrielClient): Promise<OrchestrationTopologySnapshot | null> {
  if (client.state !== "open") return null;
  try {
    const parsed = OrchestrationTopologySnapshotSchema.safeParse(
      await client.request("orchestration.topology", {}),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Creates the interactive Uriel TUI controller and keyboard state machine. */
export function createTuiApp(deps: TuiAppDeps): TuiApp {
  const attachFn = deps.attachFn ?? attachTui;
  const stateListeners = new Set<(state: TuiState) => void>();

  let state = createInitialTuiState({
    serverUrl: deps.config.serverUrl,
    noColor: deps.config.noColor,
    connection: deps.client.state,
  });
  let running = false;
  let quitResolver: (() => void) | null = null;
  let unsubClientState: (() => void) | null = null;
  let stoppedDuringStart = false;

  function setState(updater: (prev: TuiState) => TuiState): void {
    state = updater(state);
    for (const listener of [...stateListeners]) {
      listener(state);
    }
  }

  const streamSync = createStreamSync(deps.client, setState);
  deps.onServerLost?.((reason, next) => {
    deps.client.close();
    const ending = reason.split("\n")[0] ?? "";
    const errorMessage =
      next === undefined
        ? `The Uriel server stopped (${ending}). Press q, then run it again.`
        : `${reason} Press q to quit.`;
    setState((prev) => ({ ...prev, connection: deps.client.state, errorMessage }));
  });

  function currentWidth(): number {
    return deps.renderWidth ?? deps.stdout?.columns ?? 96;
  }

  function render(): string {
    return renderScreen(state, { width: currentWidth(), noColor: state.noColor });
  }

  async function submitCouncilPrompt(
    prompt: string,
    format: CouncilFormat = "fugu",
    groupId?: string,
  ): Promise<void> {
    const trimmed = prompt.trim();
    if (trimmed === "") return;
    setState((prev) => ({
      ...prev,
      activeTab: "council",
      promptMode: false,
      promptDraft: "",
      statusMessage: `Running ${format} council...`,
      errorMessage: null,
    }));
    try {
      const response = await deps.client.runFuguCompletion({
        model: modelForFormat(format),
        messages: [{ role: "user", content: trimmed }],
        stream: false,
        ...(groupId !== undefined ? { uriel_group_id: groupId } : {}),
      });
      setState((prev) => ({
        ...prev,
        lastCompletion: { prompt: trimmed, format, response },
        statusMessage: `Council completed (${response.uriel_meta?.agreement ?? "done"})`,
        errorMessage: null,
      }));
    } catch (error) {
      setState((prev) => ({
        ...prev,
        errorMessage: error instanceof Error ? error.message : String(error),
      }));
    }
  }

  async function refresh(): Promise<void> {
    setState((prev) => ({ ...prev, statusMessage: "Refreshing...", errorMessage: null }));
    try {
      const [health, usageHistory, openAiModels, topology] = await Promise.all([
        deps.client.health().catch(() => null),
        deps.client.state === "open"
          ? deps.client.request("usage.history", { range: "7d" }).catch(() => null)
          : Promise.resolve(null),
        deps.client.listOpenAiModels().catch(() => []),
        readTopology(deps.client),
      ]);
      setState((prev) => ({
        ...prev,
        health: health ?? prev.health,
        usageHistory: usageHistory ?? prev.usageHistory,
        openAiModels: openAiModels.length > 0 ? openAiModels : prev.openAiModels,
        topology: topology ?? prev.topology,
        statusMessage: "Refreshed",
        errorMessage: null,
      }));
    } catch (error) {
      setState((prev) => ({
        ...prev,
        errorMessage: error instanceof Error ? error.message : String(error),
      }));
    }
  }

  async function triggerAttachSelected(): Promise<void> {
    const connectors = deriveConnectorList(state.shell.providers);
    const selected = connectors[Math.max(0, Math.min(state.selectedIndex, connectors.length - 1))];
    if (selected === undefined || selected.command === null) {
      setState((prev) => ({
        ...prev,
        errorMessage: "Selected connector has no executable command configured",
      }));
      return;
    }

    const stdin = deps.stdin;
    const stdout = deps.stdout;
    setState((prev) => ({
      ...prev,
      statusMessage: `Attaching ${selected.label}...`,
      errorMessage: null,
    }));
    try {
      const result = await attachFn(selected.command, [...selected.args], {
        env: deps.config.env,
        beforeSpawn: () => {
          if (running && stdin?.isTTY && stdin.setRawMode) stdin.setRawMode(false);
          if (running) stdout?.write(leaveAltScreen());
        },
        afterExit: () => {
          if (running) stdout?.write(enterAltScreen());
          if (running && stdin?.isTTY && stdin.setRawMode) stdin.setRawMode(true);
        },
      });
      setState((prev) => ({
        ...prev,
        statusMessage: `${selected.label} exited (${result.exitCode ?? result.signal ?? "ok"})`,
        errorMessage: null,
      }));
    } catch (error) {
      setState((prev) => ({
        ...prev,
        errorMessage: error instanceof Error ? error.message : String(error),
      }));
    }
  }

  async function handlePromptKey(key: KeyStroke): Promise<KeyActionResult> {
    const seq = key.sequence ?? "";
    const name = key.name ?? "";
    if (name === "escape") {
      setState((prev) => ({ ...prev, promptMode: false, promptDraft: "" }));
    } else if (name === "return" || name === "enter") {
      await submitCouncilPrompt(state.promptDraft);
    } else if (name === "backspace") {
      setState((prev) => ({ ...prev, promptDraft: prev.promptDraft.slice(0, -1) }));
    } else if (seq.length === 1 && !key.ctrl && !key.meta && seq >= " ") {
      setState((prev) => ({ ...prev, promptDraft: prev.promptDraft + seq }));
    }
    return { quit: false, rendered: render() };
  }

  async function handleKey(input: string | KeyStroke): Promise<KeyActionResult> {
    const key = normalizeKey(input);
    const seq = key.sequence ?? "";
    const name = key.name ?? "";

    if ((key.ctrl && name === "c") || seq === "\x03") {
      quitResolver?.();
      return { quit: true, rendered: render() };
    }
    if (state.promptMode) return handlePromptKey(key);
    if (seq === "q" || name === "q") {
      quitResolver?.();
      return { quit: true, rendered: render() };
    }
    if (seq === "?") {
      setState((prev) => ({ ...prev, helpOpen: !prev.helpOpen }));
      return { quit: false, rendered: render() };
    }
    if (state.helpOpen && name === "escape") {
      setState((prev) => ({ ...prev, helpOpen: false }));
      return { quit: false, rendered: render() };
    }

    const tabMatch = TUI_TABS.find((tab) => tab.key === seq || tab.key === name);
    if (tabMatch !== undefined) {
      setState((prev) => ({
        ...prev,
        activeTab: tabMatch.id,
        selectedIndex: 0,
        helpOpen: false,
        errorMessage: null,
      }));
      return { quit: false, rendered: render() };
    }

    if (seq === "j" || name === "j" || name === "down") {
      const count = activeTabItemCount(state);
      setState((prev) => ({
        ...prev,
        selectedIndex: count <= 0 ? 0 : Math.min(count - 1, prev.selectedIndex + 1),
      }));
    } else if (seq === "k" || name === "k" || name === "up") {
      setState((prev) => ({ ...prev, selectedIndex: Math.max(0, prev.selectedIndex - 1) }));
    } else if (seq === "a" || name === "a" || seq === "d" || name === "d") {
      const approvals = deriveApprovalItems(state);
      const selected = approvals[Math.max(0, Math.min(state.selectedIndex, approvals.length - 1))];
      if (selected !== undefined) {
        try {
          const message = await resolveApprovalAction(
            deps.client,
            selected,
            seq === "a" || name === "a",
          );
          setState((prev) => ({ ...prev, statusMessage: message, errorMessage: null }));
        } catch (error) {
          setState((prev) => ({
            ...prev,
            errorMessage: error instanceof Error ? error.message : String(error),
          }));
        }
      }
    } else if (seq === "c" || name === "c") {
      setState((prev) => ({ ...prev, promptMode: true, promptDraft: "", activeTab: "council" }));
    } else if (seq === "r" || name === "r") {
      await refresh();
    } else if ((name === "return" || name === "enter") && state.activeTab === "connectors") {
      await triggerAttachSelected();
    }
    return { quit: false, rendered: render() };
  }

  async function start(): Promise<void> {
    stoppedDuringStart = false;
    unsubClientState?.();
    unsubClientState = deps.client.onStateChange((connection) => {
      setState((prev) => ({ ...prev, connection }));
    });
    await deps.client.connect();
    setState((prev) => ({ ...prev, connection: deps.client.state }));
    streamSync.startSubscriptions();
    await refresh();
  }

  function stop(): void {
    stoppedDuringStart = true;
    running = false;
    streamSync.stopSubscriptions();
    unsubClientState?.();
    unsubClientState = null;
    deps.client.close();
    quitResolver?.();
    quitResolver = null;
  }

  async function run(): Promise<void> {
    const stdin = deps.stdin ?? process.stdin;
    const stdout = deps.stdout ?? process.stdout;
    running = true;

    const paint = (): void => {
      if (running) stdout.write(`${SCREEN_CLEAR}${render()}\n`);
    };

    try {
      await start().catch((error: unknown) => {
        setState((prev) => ({
          ...prev,
          errorMessage: error instanceof Error ? error.message : String(error),
        }));
      });
      if (stoppedDuringStart) return;

      stdout.write(enterAltScreen());
      paint();
      stateListeners.add(paint);

      emitKeypressEvents(stdin);
      if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(true);
      stdin.resume();

      await new Promise<void>((resolveQuit) => {
        const onKeypress = (_str: string | undefined, key: Key): void => {
          void handleKey(key).then((res) => {
            if (res.quit) quitResolver?.();
            else paint();
          });
        };
        const onResize = (): void => paint();
        stdin.on("keypress", onKeypress);
        stdout.on("resize", onResize);
        quitResolver = () => {
          stdin.off("keypress", onKeypress);
          stdout.off("resize", onResize);
          resolveQuit();
        };
      });
    } finally {
      stateListeners.delete(paint);
      if (stdin.isTTY && stdin.setRawMode) stdin.setRawMode(false);
      stdin.pause();
      stdout.write(leaveAltScreen());
      stop();
    }
  }

  return {
    getState: () => state,
    render,
    subscribeState(listener) {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    handleKey,
    refresh,
    submitCouncilPrompt,
    start,
    run,
    stop,
  };
}
