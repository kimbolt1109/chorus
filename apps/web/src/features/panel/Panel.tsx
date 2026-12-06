import type { RpcResult } from "@chorus/core";
import { useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Tabs } from "@/ui/controls/Tabs";
import { Badge } from "@/ui/display/Badge";
import { DiffView } from "@/ui/display/Diff";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import "./Panel.css";

/** What the right panel is showing. */
export type PanelTab = "diff" | "files" | "terminal";

type DiffFile = RpcResult<"git.diff">["files"][number];
type FileEntry = RpcResult<"files.search">[number];

export function Panel({
  tab,
  onTab,
  threadId,
  projectId,
}: {
  tab: PanelTab;
  onTab(tab: PanelTab): void;
  threadId: string | null;
  projectId: string | null;
}) {
  const { client } = useRpc();
  return (
    <div className="panel__tabs">
      <Tabs
        label="Right panel"
        value={tab}
        onChange={(id) => onTab(id as PanelTab)}
        items={[
          {
            id: "diff",
            label: "Diff",
            panel:
              threadId === null ? (
                <EmptyState
                  title="No thread selected"
                  description="Open a thread to see its changes."
                  icon="branch"
                />
              ) : (
                <DiffTab threadId={threadId} client={client} />
              ),
          },
          {
            id: "files",
            label: "Files",
            panel:
              projectId === null ? (
                <EmptyState
                  title="No project selected"
                  description="Open a project to browse its files."
                  icon="folder"
                />
              ) : (
                <FilesTab projectId={projectId} threadId={threadId} client={client} />
              ),
          },
          {
            id: "terminal",
            label: "Terminal",
            panel: <TerminalTab projectId={projectId} threadId={threadId} client={client} />,
          },
        ]}
      />
    </div>
  );
}

function DiffTab({ threadId, client }: { threadId: string; client: RpcClient }) {
  const toast = useToast();
  const [scope, setScope] = useState<"thread" | "run">("thread");
  const [files, setFiles] = useState<DiffFile[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFiles(null);
    setError(null);
    client
      .call("git.diff", { threadId, scope })
      .then((result) => {
        if (cancelled) return;
        setFiles(result.files);
        setSelected(
          (current) =>
            result.files.find((file) => file.path === current)?.path ??
            result.files[0]?.path ??
            null,
        );
      })
      .catch((reason: unknown) => {
        if (!cancelled)
          setError(reason instanceof Error ? reason.message : "Could not read the diff");
      });
    return () => {
      cancelled = true;
    };
  }, [client, threadId, scope, attempt]);

  if (error !== null) {
    return (
      <EmptyState title="Can't read the diff" description={error} icon="alert-circle">
        <Button onClick={() => setAttempt((current) => current + 1)}>Try again</Button>
      </EmptyState>
    );
  }

  if (files === null) {
    return (
      <div
        className="skeleton"
        style={{ height: 240 }}
        aria-busy="true"
        aria-label="Loading diff"
      />
    );
  }

  if (files.length === 0) {
    return (
      <EmptyState
        title="No changes"
        description={
          scope === "thread"
            ? "This thread hasn't changed any files yet."
            : "The last turn hasn't changed any files."
        }
        icon="branch"
      />
    );
  }

  const current = files.find((file) => file.path === selected) ?? files[0];

  return (
    <div className="panel__diff">
      <div className="panel__tools">
        <Select
          label="Diff scope"
          value={scope}
          onChange={(event) => setScope(event.target.value === "run" ? "run" : "thread")}
        >
          <option value="thread">Whole thread</option>
          <option value="run">Last turn</option>
        </Select>
        <span className="spacer" />
        <Button
          variant="ghost"
          icon="copy"
          onClick={() => {
            const all = files.map((file) => file.patch).join("\n");
            void navigator.clipboard
              ?.writeText(all)
              .then(() => toast({ kind: "success", title: "Diff copied" }));
          }}
        >
          Copy
        </Button>
      </div>

      <div className="filelist">
        {files.map((file) => (
          <button
            type="button"
            className="file"
            key={file.path}
            aria-current={file.path === current?.path}
            onClick={() => setSelected(file.path)}
          >
            <span className="file__st" data-s={file.kind !== "modify" ? "A" : "M"}>
              {file.kind !== "modify" ? "A" : "M"}
            </span>
            <span className="path truncate">{file.path}</span>
          </button>
        ))}
      </div>

      {current && (
        <div className="panel__file">
          <div className="panel__filehead">
            <span className="path mono truncate">{current.path}</span>
            <span className="spacer" />
            <Badge mono>{current.kind}</Badge>
          </div>
          <DiffView diff={current.patch} wrap />
        </div>
      )}
    </div>
  );
}

function FilesTab({
  projectId,
  threadId,
  client,
}: {
  projectId: string;
  threadId: string | null;
  client: RpcClient;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<FileEntry[]>([]);
  const [open, setOpen] = useState<{
    path: string;
    text: string;
    truncated: boolean;
    binary: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === "") {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      client
        .call("files.search", {
          projectId,
          query: trimmed,
          limit: 50,
          ...(threadId === null ? {} : { threadId }),
        })
        .then((entries) => {
          if (!cancelled) setResults(entries);
        })
        .catch((reason: unknown) => {
          if (!cancelled)
            setError(reason instanceof Error ? reason.message : "Could not search files");
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, projectId, query, threadId]);

  async function read(path: string) {
    setError(null);
    try {
      const result = await client.call("files.read", {
        projectId,
        path,
        ...(threadId === null ? {} : { threadId }),
      });
      setOpen({ path, ...result });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not read the file");
    }
  }

  return (
    <div className="panel__files">
      <Input
        label="Search files"
        icon="search"
        placeholder="Path or file name"
        mono
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {error !== null && (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert-circle" />
          <p>{error}</p>
        </div>
      )}
      {searching && <span className="faint">Searching…</span>}
      {!searching && query.trim() !== "" && results.length === 0 && (
        <p className="faint">No files match.</p>
      )}
      {results.length > 0 && (
        <div className="filelist">
          {results.map((entry) => (
            <button
              type="button"
              className="file"
              key={entry.path}
              aria-current={open?.path === entry.path}
              onClick={() => void read(entry.path)}
            >
              <Icon name={entry.kind === "dir" ? "folder" : "file"} size="sm" />
              <span className="path truncate">{entry.path}</span>
            </button>
          ))}
        </div>
      )}
      {open !== null && (
        <div className="panel__file">
          <div className="panel__filehead">
            <span className="path mono truncate">{open.path}</span>
            <span className="spacer" />
            {open.truncated && <Badge variant="warning">truncated</Badge>}
          </div>
          {open.binary ? (
            <p className="faint">Binary file, not shown.</p>
          ) : (
            <pre className="snippet" aria-label={open.path}>
              {open.text}
            </pre>
          )}
        </div>
      )}
      {query.trim() === "" && (
        <EmptyState
          title="Browse the project"
          description="Search for part of a path or file name, then open it here."
          icon="search"
        />
      )}
    </div>
  );
}

function TerminalTab({
  projectId,
  threadId,
  client,
}: {
  projectId: string | null;
  threadId: string | null;
  client: RpcClient;
}) {
  const toast = useToast();
  const [terminalId, setTerminalId] = useState<string | null>(null);
  const [output, setOutput] = useState("");
  const [command, setCommand] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Terminal output is not persisted; it arrives on the topic while subscribed.
  useEffect(() => {
    if (terminalId === null) return;
    return client.subscribe(
      { kind: "terminal", terminalId },
      {
        snapshot: () => setOutput(""),
        event: () => undefined,
        synced: () => undefined,
        ended: () => {
          setTerminalId(null);
          setOutput("");
        },
        output: (mode, text) =>
          setOutput((current) => (mode === "replace" ? text : current + text)),
      },
    );
  }, [client, terminalId]);

  async function open() {
    if (projectId === null) return;
    setError(null);
    try {
      const result = await client.call("terminals.open", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        cols: 100,
        rows: 30,
      });
      setTerminalId(result.terminalId);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not open a terminal";
      setError(message);
      toast({ kind: "danger", title: "Could not open a terminal", message });
    }
  }

  function send() {
    if (terminalId === null) return;
    const data = command + "\r";
    setCommand("");
    void client
      .call("terminals.input", { terminalId, data })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : "Could not send to the terminal"),
      );
  }

  if (projectId === null) {
    return (
      <EmptyState
        title="No project selected"
        description="Open a project to start a terminal."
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
        <Button variant="primary" icon="terminal" onClick={() => void open()}>
          Open terminal
        </Button>
        {error !== null && <p className="field__error">{error}</p>}
      </EmptyState>
    );
  }

  return (
    <div className="term">
      <div className="term__head">
        <Icon name="terminal" />
        <span className="mono truncate">{terminalId}</span>
        <span className="spacer" />
        <Button
          variant="ghost"
          icon="x"
          onClick={() => {
            void client.call("terminals.close", { terminalId }).catch(() => undefined);
            setTerminalId(null);
            setOutput("");
          }}
        >
          Close
        </Button>
      </div>
      <pre className="term__out snippet" aria-label="Terminal output">
        {output}
        <span className="caret" />
      </pre>
      <form
        className="term__form"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <label className="sr-only" htmlFor="terminal-input">
          Terminal command
        </label>
        <input
          id="terminal-input"
          className="input input--mono"
          placeholder="Type a command and press Enter"
          value={command}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setCommand(event.target.value)}
        />
      </form>
    </div>
  );
}
