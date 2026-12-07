import type { Attachment, RequestState, ThreadItem, ToolDisplayMode, TurnItem } from "@chorus/core";
import type { ReactNode } from "react";

import type { PanelTab } from "@/features/panel/Panel";
import { readSessionToken } from "@/lib/rpc/sessionToken";
import { Button } from "@/ui/controls/Button";
import { Badge } from "@/ui/display/Badge";
import { DiffView, diffStat } from "@/ui/display/Diff";
import { Spinner } from "@/ui/display/Spinner";
import { Icon, type IconName } from "@/ui/icons/Icon";

import { CommandCard } from "./CommandCard";
import { formatBytes } from "./composerMenus";
import { renderMarkdown } from "./markdown";
import { RequestCard } from "./RequestCard";
import { childrenOf } from "./transcript";
import { visibleAgentItems } from "./toolDisplay";
import "./TurnItems.css";

/** A collapsible tool row: icon, verb, target, meta, and an expandable preview. */
export function ToolRow({
  item,
  verb,
  target,
  meta,
  icon,
  standalone,
  children,
}: {
  item: TurnItem;
  verb: string;
  target: string;
  meta?: ReactNode;
  icon: IconName;
  standalone?: boolean;
  children?: ReactNode;
}) {
  const failed = item.status === "failed" || item.status === "declined";
  const running = item.status === "running";
  return (
    <details
      className={standalone ? "tool tool--standalone" : "tool"}
      data-status={failed ? "error" : running ? "running" : undefined}
    >
      <summary>
        <Icon className="tool__icon" name={failed ? "circle-x" : icon} />
        <span className="tool__verb">{verb}</span>
        <span className="tool__target truncate">{target}</span>
        {running && (
          <span className="tool__live">
            <span className="eq" role="status" aria-label="Running">
              <i />
              <i />
              <i />
            </span>
          </span>
        )}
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

function attachmentImageUrl(attachment: Attachment): string | null {
  if (attachment.kind !== "image") return null;
  if (attachment.id.startsWith("demo-")) return null;
  const token = readSessionToken();
  const base = `/api/attachments/${encodeURIComponent(attachment.id)}`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

/** Renders one transcript turn item. */
export function TranscriptItem({
  item,
  allItems,
  threadId,
  standaloneTool,
  toolDisplay = "all",
  requestsById,
  onOpenPanel,
  onStop,
}: {
  item: TurnItem;
  allItems?: readonly ThreadItem[];
  threadId?: string;
  standaloneTool?: boolean;
  toolDisplay?: ToolDisplayMode;
  requestsById?: ReadonlyMap<string, RequestState>;
  onOpenPanel?(tab?: PanelTab): void;
  onStop?(): void;
}) {
  switch (item.type) {
    case "user_message":
      return (
        <section className="turn" aria-label="You">
          <div className="turn__head">
            <span className="turn__who">You</span>
          </div>
          <div className="turn__body">
            {item.text !== "" && <div className="user-msg">{item.text}</div>}
            {item.attachments.length > 0 && (
              <div className="user-attachments" aria-label="Attachments">
                {item.attachments.map((attachment) => {
                  const src = attachmentImageUrl(attachment);
                  return (
                    <div
                      key={attachment.id}
                      className={"user-attachment" + (src ? " user-attachment--image" : "")}
                    >
                      {src ? (
                        <img
                          className="user-attachment__img"
                          src={src}
                          alt={attachment.name}
                          loading="lazy"
                        />
                      ) : (
                        <Icon name="file" size="sm" />
                      )}
                      <span className="truncate">{attachment.name}</span>
                      <span className="faint num">{formatBytes(attachment.bytes)}</span>
                    </div>
                  );
                })}
              </div>
            )}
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
        <details className="tool tool--standalone tool--reasoning" open={item.streaming}>
          <summary>
            <Icon className="tool__icon" name="sparkles" />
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

    case "command":
      return <CommandCard item={item} threadId={threadId} onStop={onStop} />;

    case "file_change":
      return (
        <div className="editcard">
          {item.changes.map((change, index) => {
            const stat = change.diff ? diffStat(change.diff) : null;
            return (
              <div key={change.path + index}>
                <div className="editcard__head">
                  <Icon name="edit" />
                  <span className="path mono truncate">{change.path}</span>
                  {change.kind !== "modify" && <Badge mono>{change.kind}</Badge>}
                  {change.movePath && (
                    <>
                      <Icon name="chevron-right" size="sm" />
                      <span className="path mono truncate">{change.movePath}</span>
                    </>
                  )}
                  {stat && (
                    <span className="diffstat num">
                      <span className="add">+{stat.added}</span>
                      <span className="del">-{stat.removed}</span>
                    </span>
                  )}
                  <span className="spacer" />
                  {item.status === "completed" && <Badge variant="success">Applied</Badge>}
                  {onOpenPanel && (
                    <Button variant="ghost" icon="panel-right" onClick={() => onOpenPanel("diff")}>
                      Open in panel
                    </Button>
                  )}
                </div>
                {change.diff && <DiffView diff={change.diff} />}
              </div>
            );
          })}
        </div>
      );

    case "tool_call": {
      const preview = item.resultPreview ?? item.inputPreview ?? "";
      return (
        <ToolRow
          item={item}
          icon={toolIcon(item.kind)}
          verb={item.toolName}
          target={item.title}
          standalone={standaloneTool}
        >
          {preview !== "" && <pre className="snippet">{preview}</pre>}
        </ToolRow>
      );
    }

    case "subagent": {
      const nested =
        allItems === undefined ? [] : visibleAgentItems(childrenOf(allItems, item), toolDisplay);
      return (
        <details className="subagent" open={item.status === "running"}>
          <summary>
            <Icon name="team" />
            <span className="subagent__name">{item.name}</span>
            <span className="muted truncate">{item.description}</span>
            <span className="spacer" />
            {item.status === "running" ? (
              <Spinner label="Working" />
            ) : item.status === "completed" ? (
              <Badge variant="success">Done</Badge>
            ) : item.status === "failed" ? (
              <Badge variant="danger">Failed</Badge>
            ) : null}
            <Icon className="tool__chev" size="sm" name="chevron-right" />
          </summary>
          <div className="subagent__body">
            {item.summary && <p>{item.summary}</p>}
            {nested.map((child) => (
              <TranscriptItem
                key={child.item.id}
                item={child.item}
                allItems={allItems}
                threadId={threadId}
                standaloneTool
                toolDisplay={toolDisplay}
                requestsById={requestsById}
                onOpenPanel={onOpenPanel}
                onStop={onStop}
              />
            ))}
          </div>
        </details>
      );
    }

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

    case "request": {
      const resolved = requestsById?.get(item.requestId);
      if (!resolved || resolved.status === "open") return null;
      return <RequestCard request={resolved} busy={false} onDecide={() => undefined} />;
    }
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
