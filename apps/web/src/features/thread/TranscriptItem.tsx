import type { TurnItem } from "@chorus/core";
import { useState, type ReactNode } from "react";

import { Badge } from "@/ui/display/Badge";
import { Icon, type IconName } from "@/ui/icons/Icon";

import { renderMarkdown } from "./markdown";
import { diffStat } from "./transcript";

/** A collapsible tool row: icon, verb, target, meta, and an expandable preview. */
export function ToolRow({
  item,
  verb,
  target,
  meta,
  icon,
  children,
}: {
  item: TurnItem;
  verb: string;
  target: string;
  meta?: ReactNode;
  icon: IconName;
  children?: ReactNode;
}) {
  const failed = item.status === "failed" || item.status === "declined";
  const running = item.status === "running";
  return (
    <details className="tool" data-status={failed ? "error" : running ? "running" : undefined}>
      <summary>
        <Icon className="tool__icon" name={failed ? "circle-x" : icon} />
        <span className="tool__verb">{verb}</span>
        <span className="tool__target truncate">{target}</span>
        {running && <span className="tool__live" aria-label="Running" />}
        {meta && <span className="tool__meta">{meta}</span>}
        <Icon className="tool__chev" size="sm" name="chevron-right" />
      </summary>
      {children && <div className="tool__body">{children}</div>}
    </details>
  );
}

function toolIcon(kind: "read" | "search" | "fetch" | "web_search" | "mcp" | "other"): IconName {
  switch (kind) {
    case "read":
      return "file";
    case "search":
      return "search";
    case "fetch":
    case "web_search":
      return "corner-down-right";
    default:
      return "terminal";
  }
}

function metaFor(item: TurnItem): ReactNode {
  if (item.type === "file_change") {
    const stat = item.changes.reduce(
      (total, change) => {
        if (change.diff === undefined) return total;
        const next = diffStat(change.diff);
        return { added: total.added + next.added, removed: total.removed + next.removed };
      },
      { added: 0, removed: 0 },
    );
    return (
      <span className="diffstat num">
        <span className="add">+{stat.added}</span> <span className="del">-{stat.removed}</span>
      </span>
    );
  }
  if (item.type === "command" && item.exitCode !== undefined) {
    return <span className="num">exit {item.exitCode}</span>;
  }
  return null;
}

/** Renders one transcript turn item. Pure: no RPC, no global state. */
export function TranscriptItem({ item }: { item: TurnItem }) {
  switch (item.type) {
    case "user_message":
      return (
        <section className="turn" aria-label="You">
          <div className="turn__head">
            <span className="turn__who">You</span>
          </div>
          <div className="turn__body">
            <div className="user-msg">{item.text}</div>
          </div>
        </section>
      );

    case "assistant_message":
      return (
        <section className="turn turn--agent" aria-label="Assistant">
          <div className="turn__body">
            <div className="prose">
              {renderProse(item.text)}
              {item.streaming && <span className="caret" aria-label="Writing" />}
            </div>
          </div>
        </section>
      );

    case "reasoning":
      return (
        <details className="tool tool--reasoning" open={item.streaming}>
          <summary>
            <Icon className="tool__icon" name="team2" />
            <span className="tool__verb">Thinking</span>
            <span className="tool__target truncate">{firstLine(item.text)}</span>
            <Icon className="tool__chev" size="sm" name="chevron-right" />
          </summary>
          <div className="tool__body">
            <pre className="snippet snippet--reasoning">{item.text}</pre>
          </div>
        </details>
      );

    case "todo_list":
      return (
        <div className="todo" role="list" aria-label="Todo list">
          <div className="todo__head">
            <Icon name="list" />
            <span>Todo</span>
            <span className="muted num">
              {item.entries.filter((entry) => entry.status === "completed").length}/
              {item.entries.length}
            </span>
          </div>
          {item.entries.map((entry, index) => (
            <div
              className="todo__item"
              data-state={entry.status === "completed" ? "done" : entry.status}
              role="listitem"
              key={index}
            >
              <span className="todo__check" aria-hidden="true">
                {entry.status === "completed" ? <Icon name="check" size="sm" /> : null}
              </span>
              <span className="todo__text">{entry.text}</span>
            </div>
          ))}
        </div>
      );

    case "proposed_plan":
      return (
        <section className="card" aria-label="Proposed plan">
          <header className="card__head">
            <h3 className="card__title">Proposed plan</h3>
          </header>
          <div className="card__body prose">{renderProse(item.markdown)}</div>
        </section>
      );

    case "command": {
      const running = item.status === "running";
      const preview = item.outputPreview ?? "";
      return (
        <div
          className="cmdcard"
          data-status={item.status === "failed" ? "error" : running ? "running" : undefined}
        >
          <div className="cmdcard__head">
            <Icon name="terminal" />
            <code className="cmdcard__cmd mono truncate">{item.command}</code>
            {item.cwd && <span className="path mono truncate">{item.cwd}</span>}
            {item.exitCode !== undefined && (
              <Badge variant={item.exitCode === 0 ? "success" : "danger"}>
                exit {item.exitCode}
              </Badge>
            )}
          </div>
          {preview !== "" && (
            <pre className="snippet" aria-label="Command output">
              {preview}
              {running && <span className="caret" />}
            </pre>
          )}
        </div>
      );
    }

    case "file_change":
      return (
        <div className="editcard">
          {item.changes.map((change, index) => (
            <div key={change.path + index}>
              <div className="editcard__head">
                <Icon name="edit" />
                <span className="path mono">{change.path}</span>
                {change.kind !== "modify" && <Badge>{change.kind}</Badge>}
                {change.movePath && (
                  <>
                    <Icon name="chevron-right" size="sm" />
                    <span className="path mono">{change.movePath}</span>
                  </>
                )}
              </div>
              {change.diff && <DiffView diff={change.diff} />}
            </div>
          ))}
        </div>
      );

    case "tool_call": {
      const preview = item.resultPreview ?? item.inputPreview ?? "";
      const meta = metaFor(item);
      return (
        <ToolRow
          item={item}
          icon={toolIcon(item.kind)}
          verb={item.toolName}
          target={item.title}
          meta={meta}
        >
          {preview !== "" && <pre className="snippet">{preview}</pre>}
        </ToolRow>
      );
    }

    case "subagent":
      return (
        <details className="subagent" open={item.status === "running"}>
          <summary>
            <Icon name="team" />
            <span className="subagent__name">{item.name}</span>
            <span className="muted truncate">{item.description}</span>
            {item.status === "running" && <Spinner label="Working" />}
          </summary>
          <div className="subagent__body">{item.summary && <p>{item.summary}</p>}</div>
        </details>
      );

    case "error":
      return (
        <div className="notice notice--danger" role="alert">
          <Icon name="circle-x" />
          <div>
            <strong>{failureTitle(item.failure.class)}</strong>
            <p>{item.failure.message}</p>
            {item.failure.resetsAt && (
              <p className="muted">Resets {new Date(item.failure.resetsAt).toLocaleString()}</p>
            )}
          </div>
        </div>
      );

    case "notice":
      return (
        <div className="notice" data-level={item.level}>
          <Icon name={item.level === "warning" ? "alert-triangle" : "info"} />
          <p>{item.text}</p>
        </div>
      );

    case "handoff":
      return (
        <div className="notice">
          <Icon name="branch" />
          <p>
            Handed off from <code>{item.from.model}</code> to <code>{item.to.model}</code>.{" "}
            {item.summary}
          </p>
        </div>
      );

    case "request":
      // The request card itself renders from the thread's `requests` projection.
      return null;
  }
}

function firstLine(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "");
  return line?.slice(0, 160) ?? "";
}

/** Agent prose arrives as markdown; empty text renders nothing rather than an empty block. */
export function renderProse(text: string): ReactNode[] {
  if (text.trim() === "") return [];
  return renderMarkdown(text);
}

const FAILURE_TITLES: Record<string, string> = {
  usage_limit: "Usage limit reached",
  auth: "Not signed in",
  provider_error: "Provider error",
  transport_error: "Connection lost",
  permission_error: "Permission denied",
  validation_error: "Invalid request",
  unknown: "Something went wrong",
};

/** A short human title for a failure class, falling back to the class name. */
export function failureTitle(kind: string): string {
  return FAILURE_TITLES[kind] ?? kind;
}

/** A unified diff: old and new line numbers, a sign column, and the code. */
export function DiffView({ diff, wrap }: { diff: string; wrap?: boolean }) {
  const rows = parseUnifiedDiff(diff);
  return (
    <div className={wrap ? "diff diff--wrap" : "diff"}>
      <table className="diff__body">
        <tbody>
          {rows.map((row, index) => (
            <tr className={"diff__row " + row.kind} key={index}>
              <td className="num diff__old">{row.old ?? ""}</td>
              <td className="num diff__new">{row.new ?? ""}</td>
              <td className="diff__sign">{row.sign}</td>
              <td className="diff__code">{row.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface DiffRow {
  kind: "add" | "del" | "hunk" | "ctx" | "meta";
  old: number | null;
  new: number | null;
  sign: string;
  text: string;
}

/** Parses a unified diff into numbered rows. Pure and tolerant of truncated input. */
export function parseUnifiedDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let old = 0;
  let newLine = 0;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk !== null) {
      old = Number(hunk[1]);
      newLine = Number(hunk[2]);
      rows.push({ kind: "hunk", old: null, new: null, sign: "", text: line });
      continue;
    }
    if (/^(---|\+\+\+|diff |index |rename |new file|deleted file|similarity )/.test(line)) {
      rows.push({ kind: "meta", old: null, new: null, sign: "", text: line });
      continue;
    }
    const sign = line[0] ?? " ";
    const text = line.slice(1);
    if (sign === "+") {
      rows.push({ kind: "add", old: null, new: newLine++, sign, text });
    } else if (sign === "-") {
      rows.push({ kind: "del", old: old++, new: null, sign, text });
    } else if (sign === " " || line === "") {
      rows.push({ kind: "ctx", old: old++, new: newLine++, sign: " ", text });
    } else if (sign === "\\") {
      rows.push({ kind: "meta", old: null, new: null, sign: "", text });
    }
  }
  return rows;
}

function Spinner({ label }: { label: string }) {
  return (
    <span className="spinner" role="status" aria-label={label}>
      <Icon name="refresh" size="sm" />
    </span>
  );
}

/** A copy-to-clipboard button that confirms with a check instead of a toast. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={copied ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      <Icon name={copied ? "check" : "copy"} />
    </button>
  );
}
