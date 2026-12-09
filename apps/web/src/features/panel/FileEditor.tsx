import { useEffect, useState, type KeyboardEvent } from "react";

import { addComposerReference } from "@/features/thread/composerDraftBus";
import { renderProse } from "@/features/thread/TranscriptItem";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Badge } from "@/ui/display/Badge";
import { CodeBlock } from "@/ui/display/CodeBlock";
import { languageForPath } from "@/ui/display/shikiHighlighter";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import "./FileEditor.css";

export interface OpenedFile {
  path: string;
  text: string;
  truncated: boolean;
  binary: boolean;
  mtimeMs?: number;
  /** A draft that is not on disk yet: it opens in the editor and is written only on Save. */
  unsaved?: boolean;
}

type Mode = "view" | "edit" | "preview" | "comment";

const MAX_TABLE_ROWS = 300;
const MARKDOWN = [".md", ".markdown"];
const HTML = [".html", ".htm"];
const DELIMITED = [".csv", ".tsv"];

/** The mode a file can preview in, if it has one. */
export function previewMode(path: string): "markdown" | "html" | "table" | null {
  const lower = path.toLowerCase();
  if (MARKDOWN.some((extension) => lower.endsWith(extension))) return "markdown";
  if (HTML.some((extension) => lower.endsWith(extension))) return "html";
  if (DELIMITED.some((extension) => lower.endsWith(extension))) return "table";
  return null;
}

/** A small RFC 4180-ish reader: quoted fields keep their delimiter and newlines. */
export function parseDelimited(text: string, delimiter: "," | "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function TablePreview({ path, text }: { path: string; text: string }) {
  const delimiter = path.toLowerCase().endsWith(".tsv") ? "\t" : ",";
  const rows = parseDelimited(text, delimiter);
  const header = rows[0] ?? [];
  const body = rows.slice(1, MAX_TABLE_ROWS + 1);
  return (
    <div className="file-editor__table md-table-wrap">
      <table className="md-table">
        <thead>
          <tr>
            {header.map((cell, index) => (
              <th scope="col" key={index}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {header.map((_, cellIndex) => (
                <td key={cellIndex}>{row[cellIndex] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length - 1 > MAX_TABLE_ROWS && (
        <p className="faint">
          Showing the first {MAX_TABLE_ROWS} of {rows.length - 1} rows.
        </p>
      )}
    </div>
  );
}

/** Read, edit, preview, and comment on one workspace file. */
export function FileEditor({
  projectId,
  threadId,
  client,
  file,
  onSaved,
  onReload,
}: {
  projectId: string | null;
  threadId: string | null;
  client: RpcClient;
  file: OpenedFile;
  onSaved(text: string, mtimeMs: number): void;
  onReload(): void;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>(file.unsaved === true ? "edit" : "view");
  const [draft, setDraft] = useState(file.text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lineNumber, setLineNumber] = useState("1");
  const [note, setNote] = useState("");

  const preview = previewMode(file.path);
  const editable = !file.binary && !file.truncated;
  const dirty = draft !== file.text || file.unsaved === true;

  useEffect(() => {
    if (mode !== "edit") setDraft(file.text);
  }, [file.path, file.text, file.mtimeMs, mode]);

  function switchTo(next: Mode) {
    setError(null);
    if (next === "edit" || next === "view") setDraft(file.text);
    if (next === "comment") {
      setLineNumber("1");
      setNote("");
    }
    setMode(next);
  }

  async function save() {
    if (!editable || saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await client.call("files.write", {
        projectId,
        ...(threadId === null ? {} : { threadId }),
        path: file.path,
        text: draft,
        // A new file expects an mtime of 0, so a file that appeared since the draft was made is a
        // conflict instead of being overwritten.
        ...(file.mtimeMs !== undefined
          ? { expectedMtimeMs: file.mtimeMs }
          : file.unsaved === true
            ? { expectedMtimeMs: 0 }
            : {}),
      });
      onSaved(draft, result.mtimeMs);
      setMode("view");
      toast({ kind: "success", title: "File saved" });
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "The file could not be saved. Reload before trying again.",
      );
    } finally {
      setSaving(false);
    }
  }

  function onEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (dirty) void save();
    }
    if (event.key === "Escape" && !saving) {
      event.preventDefault();
      switchTo("view");
    }
  }

  function addFileComment() {
    if (threadId === null || note.trim() === "") return;
    const line = Math.max(1, Math.floor(Number(lineNumber) || 1));
    const snippet = file.text.split("\n")[line - 1] ?? "";
    addComposerReference(threadId, {
      kind: "file_comment",
      file: file.path,
      line,
      snippet,
      comment: note.trim(),
    });
    toast({ kind: "success", title: "Comment added to composer" });
    setNote("");
    setMode("view");
  }

  return (
    <div className="panel__file">
      <div className="panel__filehead">
        <span className="path mono truncate">{file.path}</span>
        <span className="spacer" />
        {file.truncated && <Badge variant="warning">truncated</Badge>}
        {dirty && <Badge variant="warning">unsaved</Badge>}
        {preview !== null && (
          <Button
            variant="ghost"
            icon="file"
            aria-pressed={mode === "preview"}
            onClick={() => switchTo(mode === "preview" ? "view" : "preview")}
          >
            Preview
          </Button>
        )}
        <Button
          variant="ghost"
          icon="edit"
          aria-pressed={mode === "edit"}
          disabled={!editable}
          title={editable ? "Edit this file" : "Binary and truncated files cannot be edited"}
          onClick={() => switchTo(mode === "edit" ? "view" : "edit")}
        >
          Edit
        </Button>
        {threadId !== null && (
          <Button
            variant="ghost"
            icon="list"
            aria-pressed={mode === "comment"}
            onClick={() => switchTo(mode === "comment" ? "view" : "comment")}
          >
            Comment on line
          </Button>
        )}
      </div>

      {file.truncated && (
        <div className="notice notice--warning panel__notice">
          <Icon name="alert-triangle" size="sm" />
          <p>File preview truncated — open locally for the full contents.</p>
        </div>
      )}

      {error !== null && (
        <div className="notice notice--danger panel__notice" role="alert">
          <Icon name="alert-circle" size="sm" />
          <div className="file-editor__error">
            <p>{error}</p>
            <Button
              variant="secondary"
              icon="refresh"
              onClick={() => {
                setError(null);
                setDraft(file.text);
                setMode("view");
                onReload();
              }}
            >
              Reload the file
            </Button>
          </div>
        </div>
      )}

      {mode === "edit" ? (
        <div className="file-editor">
          <textarea
            className="file-editor__input"
            aria-label="File editor"
            spellCheck={false}
            rows={18}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onEditorKeyDown}
          />
          <div className="file-editor__actions">
            <span className="faint">
              {file.unsaved === true
                ? "New file, not saved yet"
                : dirty
                  ? "Unsaved changes"
                  : "No changes"}
            </span>
            <span className="spacer" />
            <Button variant="ghost" disabled={saving} onClick={() => switchTo("view")}>
              Cancel
            </Button>
            <Button
              variant="primary"
              icon="check"
              loading={saving}
              loadingLabel="Saving…"
              disabled={saving || !dirty}
              onClick={() => void save()}
            >
              Save
            </Button>
          </div>
        </div>
      ) : file.binary ? (
        <div className="notice panel__notice">
          <Icon name="file" size="sm" />
          <p>Binary file — preview not shown.</p>
        </div>
      ) : mode === "preview" && preview !== null ? (
        preview === "markdown" ? (
          <div className="file-editor__preview prose">{renderProse(file.text)}</div>
        ) : preview === "html" ? (
          <iframe className="file-editor__html" title={file.path} sandbox="" srcDoc={file.text} />
        ) : (
          <TablePreview path={file.path} text={file.text} />
        )
      ) : mode === "comment" ? (
        <div className="file-editor__comment">
          <Input
            label="Line number"
            inputMode="numeric"
            mono
            value={lineNumber}
            onChange={(event) => setLineNumber(event.target.value)}
          />
          <label className="field">
            <span className="field__label">Note</span>
            <textarea
              className="file-editor__note"
              aria-label="File comment"
              rows={3}
              placeholder="What should change on this line?"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <div className="file-editor__actions">
            <span className="spacer" />
            <Button variant="ghost" onClick={() => switchTo("view")}>
              Cancel
            </Button>
            <Button variant="primary" disabled={note.trim() === ""} onClick={addFileComment}>
              Add to thread
            </Button>
          </div>
        </div>
      ) : (
        <div className="panel__code">
          <CodeBlock
            code={file.text}
            language={languageForPath(file.path) ?? undefined}
            label={file.path}
          />
        </div>
      )}
    </div>
  );
}
