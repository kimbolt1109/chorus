import type { RpcResult } from "@chorus/core";
import { useEffect, useState } from "react";

import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Input } from "@/ui/controls/Input";
import { Badge } from "@/ui/display/Badge";
import { CodeBlock } from "@/ui/display/CodeBlock";
import { EmptyState } from "@/ui/display/EmptyState";
import { languageForPath } from "@/ui/display/shikiHighlighter";
import { Icon } from "@/ui/icons/Icon";

type FileEntry = RpcResult<"files.search">[number];

interface OpenedFile {
  path: string;
  text: string;
  truncated: boolean;
  binary: boolean;
}

export function FilesTab({
  projectId,
  threadId,
  client,
}: {
  projectId: string | null;
  threadId: string | null;
  client: RpcClient;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<FileEntry[]>([]);
  const [open, setOpen] = useState<OpenedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  // Reset state whenever the active project or thread changes.
  useEffect(() => {
    setQuery("");
    setResults([]);
    setOpen(null);
    setError(null);
    setSearching(false);
  }, [projectId, threadId]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === "" || (projectId === null && threadId === null)) {
      setResults([]);
      setError(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      setError(null);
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
          if (!cancelled) {
            setResults([]);
            setError(reason instanceof Error ? reason.message : "Could not search files");
          }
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

  async function selectEntry(entry: FileEntry) {
    setError(null);
    if (projectId === null && threadId === null) return;
    if (entry.kind === "dir") {
      setOpen(null);
      const normalized = entry.path.replace(/\/+$/, "");
      setQuery(`${normalized}/`);
      return;
    }
    try {
      const result = await client.call("files.read", {
        projectId,
        path: entry.path,
        ...(threadId === null ? {} : { threadId }),
      });
      setOpen({ path: entry.path, ...result });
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
        onChange={(event) => {
          setQuery(event.target.value);
          if (error) setError(null);
        }}
      />
      {error !== null && (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert-circle" />
          <p>{error}</p>
        </div>
      )}
      {searching && <span className="faint">Searching…</span>}
      {!searching && query.trim() !== "" && results.length === 0 && error === null && (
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
              onClick={() => void selectEntry(entry)}
            >
              <Icon name={entry.kind === "dir" ? "folder" : "file"} size="sm" />
              <span className="path mono truncate">{entry.path}</span>
              {entry.kind === "dir" && <Icon name="chevron-right" size="sm" />}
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
          {open.truncated && (
            <div className="notice notice--warning panel__notice">
              <Icon name="alert-triangle" size="sm" />
              <p>File preview truncated — open locally for the full contents.</p>
            </div>
          )}
          {open.binary ? (
            <div className="notice panel__notice">
              <Icon name="file" size="sm" />
              <p>Binary file — preview not shown.</p>
            </div>
          ) : (
            <div className="panel__code">
              <CodeBlock
                code={open.text}
                language={languageForPath(open.path) ?? undefined}
                label={open.path}
              />
            </div>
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
