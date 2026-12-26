import { appendTail } from "@chorus/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";

import { useTheme } from "@/features/theme/useTheme";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

export interface TerminalAdapter {
  cols: number;
  rows: number;
  open(container: HTMLElement): void;
  write(data: string): void;
  reset(): void;
  fit(): { cols: number; rows: number } | null;
  setTheme(theme: ITheme): void;
  onData(listener: (data: string) => void): () => void;
  dispose(): void;
}

export type TerminalFactory = (theme: ITheme) => TerminalAdapter;

const RESOLVED_COLOR = /^(rgba?\(|#|hsla?\(|color\()/;

function readStudioTerminalTheme(): ITheme {
  // Color tokens are light-dark() pairs, which only a styled element can resolve, so each one
  // is read back as a concrete color through a hidden probe in the current appearance.
  const probe = document.createElement("span");
  probe.hidden = true;
  document.body.append(probe);
  const pick = (name: string, fallback: string) => {
    probe.style.color = `var(${name})`;
    const resolved = getComputedStyle(probe).color.trim();
    return RESOLVED_COLOR.test(resolved) ? resolved : fallback;
  };
  const theme: ITheme = {
    background: pick("--inset", "#0d0d0e"),
    foreground: pick("--text", "#f5f5f7"),
    cursor: pick("--accent-text", "#2997ff"),
    cursorAccent: pick("--inset", "#0d0d0e"),
    selectionBackground: pick("--selection", "rgba(10, 132, 255, 0.32)"),
    black: pick("--inset", "#0d0d0e"),
    red: pick("--danger", "#ff6961"),
    green: pick("--success", "#30d158"),
    yellow: pick("--warning", "#ffd60a"),
    blue: pick("--accent-text", "#2997ff"),
    magenta: pick("--prov-agy", "#da8fff"),
    cyan: pick("--prov-codex", "#40c8e0"),
    white: pick("--text", "#f5f5f7"),
    brightBlack: pick("--text-3", "#a1a1a6"),
    brightRed: pick("--danger", "#ff6961"),
    brightGreen: pick("--success", "#30d158"),
    brightYellow: pick("--warning", "#ffd60a"),
    brightBlue: pick("--accent-text", "#2997ff"),
    brightMagenta: pick("--prov-agy", "#da8fff"),
    brightCyan: pick("--prov-codex", "#40c8e0"),
    brightWhite: pick("--text", "#f5f5f7"),
  };
  probe.remove();
  return theme;
}

function createXtermAdapter(theme: ITheme): TerminalAdapter {
  const fontFamily =
    getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() ||
    '"Cascadia Code", ui-monospace, monospace';
  const term = new Terminal({
    theme,
    fontFamily,
    fontSize: 13,
    lineHeight: 1.45,
    cursorBlink: true,
    convertEol: false,
    allowProposedApi: false,
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);

  return {
    get cols() {
      return Math.max(2, term.cols);
    },
    get rows() {
      return Math.max(1, term.rows);
    },
    open(container) {
      term.open(container);
      try {
        fitAddon.fit();
      } catch {
        // Container may not have measured geometry yet.
      }
    },
    write(data) {
      term.write(data);
    },
    reset() {
      term.reset();
    },
    fit() {
      try {
        fitAddon.fit();
        return { cols: Math.max(2, term.cols), rows: Math.max(1, term.rows) };
      } catch {
        return null;
      }
    },
    setTheme(next) {
      term.options.theme = next;
    },
    onData(listener) {
      const disposable = term.onData(listener);
      return () => disposable.dispose();
    },
    dispose() {
      term.dispose();
    },
  };
}

export function TerminalTab({
  projectId,
  threadId,
  client,
  createTerminal = createXtermAdapter,
}: {
  projectId: string | null;
  threadId: string | null;
  client: RpcClient;
  createTerminal?: TerminalFactory;
}) {
  const toast = useToast();
  const { theme } = useTheme();
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackOutput, setFallbackOutput] = useState<string | null>(null);
  const [fallbackInput, setFallbackInput] = useState("");

  const hostRef = useRef<HTMLDivElement>(null);
  const adapterRef = useRef<TerminalAdapter | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const endedRef = useRef(false);
  const lastSizeRef = useRef<{ cols: number; rows: number }>({ cols: 80, rows: 24 });
  const generationRef = useRef(0);

  function closeRemote(id: string | null) {
    if (id === null) return;
    void client.call("terminals.close", { terminalId: id }).catch(() => undefined);
  }

  // Close the server PTY whenever projectId/threadId changes or the component unmounts.
  useEffect(() => {
    generationRef.current += 1;
    return () => {
      generationRef.current += 1;
      const liveId = activeIdRef.current;
      activeIdRef.current = null;
      if (liveId !== null && !endedRef.current) closeRemote(liveId);
    };
  }, [client, projectId, threadId]);

  // Reset UI state when projectId/threadId changes.
  useEffect(() => {
    setTerminalId(null);
    endedRef.current = false;
    setEnded(false);
    setOpening(false);
    setError(null);
    setFallbackOutput(null);
  }, [projectId, threadId]);

  // Update xterm palette when Studio theme switches.
  useEffect(() => {
    adapterRef.current?.setTheme(readStudioTerminalTheme());
  }, [theme]);

  // Mount xterm, wire keystrokes, resize observer, and terminal output subscription.
  useEffect(() => {
    if (terminalId === null) return;
    const host = hostRef.current;
    let adapter: TerminalAdapter | null = null;
    let disposeData: (() => void) | undefined;
    let resizeObserver: ResizeObserver | undefined;

    if (host !== null) {
      try {
        adapter = createTerminal(readStudioTerminalTheme());
        adapter.open(host);
        adapterRef.current = adapter;
        setFallbackOutput(null);
        disposeData = adapter.onData((data) => {
          if (endedRef.current) return;
          void client
            .call("terminals.input", { terminalId, data })
            .catch((reason: unknown) =>
              setError(reason instanceof Error ? reason.message : "Could not send to the terminal"),
            );
        });

        const syncSize = () => {
          if (!adapter || endedRef.current) return;
          const fitted = adapter.fit();
          if (!fitted) return;
          const { cols, rows } = fitted;
          if (
            cols >= 2 &&
            rows >= 1 &&
            (cols !== lastSizeRef.current.cols || rows !== lastSizeRef.current.rows)
          ) {
            lastSizeRef.current = { cols, rows };
            void client.call("terminals.resize", { terminalId, cols, rows }).catch(() => undefined);
          }
        };

        if (typeof ResizeObserver === "function") {
          resizeObserver = new ResizeObserver(syncSize);
          resizeObserver.observe(host);
        }
        syncSize();
      } catch {
        adapter = null;
        adapterRef.current = null;
        setFallbackOutput("");
      }
    }

    const unsubscribe = client.subscribe(
      { kind: "terminal", terminalId },
      {
        snapshot: () => undefined,
        event: () => undefined,
        synced: () => undefined,
        ended: (_reason, message) => {
          endedRef.current = true;
          setEnded(true);
          if (message !== undefined) setError(message);
        },
        output: (mode, text) => {
          if (adapter) {
            if (mode === "replace") adapter.reset();
            adapter.write(text);
          } else {
            setFallbackOutput((current) =>
              appendTail(mode === "replace" ? "" : (current ?? ""), text),
            );
          }
        },
      },
    );

    return () => {
      unsubscribe();
      resizeObserver?.disconnect();
      disposeData?.();
      adapter?.dispose();
      if (adapterRef.current === adapter) adapterRef.current = null;
    };
  }, [client, createTerminal, terminalId]);

  async function openSession() {
    if ((projectId === null && threadId === null) || opening) return;
    const previous = activeIdRef.current;
    activeIdRef.current = null;
    if (previous !== null && !endedRef.current) closeRemote(previous);
    const gen = generationRef.current;
    setOpening(true);
    setError(null);
    try {
      const result = await client.call("terminals.open", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        cols: lastSizeRef.current.cols,
        rows: lastSizeRef.current.rows,
      });
      if (generationRef.current !== gen) {
        closeRemote(result.terminalId);
        return;
      }
      activeIdRef.current = result.terminalId;
      endedRef.current = false;
      setEnded(false);
      setTerminalId(result.terminalId);
    } catch (reason) {
      if (generationRef.current !== gen) return;
      const message = reason instanceof Error ? reason.message : "Could not open a terminal";
      setError(message);
      toast({ kind: "danger", title: "Could not open a terminal", message });
    } finally {
      if (generationRef.current === gen) setOpening(false);
    }
  }

  function closeManually() {
    generationRef.current += 1;
    const id = activeIdRef.current;
    activeIdRef.current = null;
    if (id !== null && !endedRef.current) closeRemote(id);
    setTerminalId(null);
    endedRef.current = false;
    setEnded(false);
    setOpening(false);
    setFallbackOutput(null);
  }

  if (projectId === null && threadId === null) {
    return (
      <EmptyState
        title="No project selected"
        description="Open a project or a thread to start a terminal."
        icon="terminal"
      />
    );
  }

  if (terminalId === null) {
    return (
      <EmptyState
        title="No terminal open"
        description="Start a shell in this project. It runs in the workspace directory."
        icon="terminal"
      >
        <Button
          variant="primary"
          icon="terminal"
          loading={opening}
          loadingLabel="Opening…"
          onClick={() => void openSession()}
        >
          Open terminal
        </Button>
        {error !== null && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
      </EmptyState>
    );
  }

  return (
    <div className="term">
      <div className="term__head">
        <Icon name="terminal" />
        <span className="mono truncate">{terminalId}</span>
        <span className="spacer" />
        <Button variant="ghost" icon="x" onClick={closeManually}>
          Close
        </Button>
      </div>

      {ended && (
        <div className="term__ended notice" role="status">
          <Icon name="info" size="sm" />
          <span>Session ended</span>
          <span className="spacer" />
          <Button
            variant="secondary"
            icon="refresh"
            loading={opening}
            onClick={() => void openSession()}
          >
            Restart
          </Button>
        </div>
      )}

      {error !== null && (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert-circle" size="sm" />
          <p>{error}</p>
        </div>
      )}

      {fallbackOutput === null ? (
        <div className="term__xterm" ref={hostRef} aria-label="Interactive terminal" />
      ) : (
        <>
          <pre className="term__out snippet" aria-label="Terminal output">
            {fallbackOutput}
          </pre>
          <form
            className="term__form"
            onSubmit={(event) => {
              event.preventDefault();
              if (ended) return;
              const data = fallbackInput + "\r";
              setFallbackInput("");
              void client
                .call("terminals.input", { terminalId, data })
                .catch((reason: unknown) =>
                  setError(
                    reason instanceof Error ? reason.message : "Could not send to the terminal",
                  ),
                );
            }}
          >
            <label className="sr-only" htmlFor="terminal-fallback-input">
              Terminal command
            </label>
            <input
              id="terminal-fallback-input"
              className="input input--mono"
              placeholder="Type a command and press Enter"
              value={fallbackInput}
              disabled={ended}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setFallbackInput(event.target.value)}
            />
          </form>
        </>
      )}
    </div>
  );
}
