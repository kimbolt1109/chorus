import type { Attachment, RequestState, ThreadItem, ToolDisplayMode, TurnItem } from "@chorus/core";
import { memo, type ReactNode } from "react";

import { RememberButton } from "@/features/facts/RememberButton";
import type { PanelTab } from "@/features/panel/Panel";
import { readSessionToken } from "@/lib/rpc/sessionToken";
import { Spinner } from "@/ui/display/Spinner";
import { Icon } from "@/ui/icons/Icon";

import { CommandCard } from "./CommandCard";
import { CutNote } from "./CutNote";
import { DiffStat, EditedFiles } from "./EditedFiles";
import { formatBytes } from "./composerMenus";
import { renderMarkdown } from "./markdown";
import { MessageRow } from "./MessageRow";
import { ReasoningRow } from "./ReasoningRow";
import { RequestCard } from "./RequestCard";
import { childrenOf } from "./transcript";
import { visibleAgentItems } from "./toolDisplay";
import { useRowBody } from "./useRowBody";
import "./TurnItems.css";

/**
 * One step in a work log: the verb, its target in code type, a chip when it did not finish, and
 * its output when there is some. A step that failed or is still running opens by itself.
 */
export function ToolRow({
  item,
  verb,
  target,
  after,
  meta,
  standalone,
  children,
}: {
  item: TurnItem;
  verb: string;
  target: string;
  /** Sits right after the target, like the counts of an edit. */
  after?: ReactNode;
  meta?: ReactNode;
  standalone?: boolean;
  children?: ReactNode;
}) {
  const failed = item.status === "failed" || item.status === "declined";
  const running = item.status === "running";
  const { hasBody, onToggle } = useRowBody(failed || running);
  const className = standalone ? "tool tool--standalone" : "tool";
  const status = failed ? "error" : running ? "running" : undefined;
  const row = (
    <>
      <span className="tool__verb">{verb}</span>
      {target !== "" && <code className="tool__target truncate">{target}</code>}
      {after}
      {failed && (
        <span className="thread-chip thread-chip--warn">
          {item.status === "failed" ? "Failed" : "Declined"}
        </span>
      )}
      {running && <Spinner label="Running" />}
      {meta && <span className="tool__meta">{meta}</span>}
    </>
  );
  if (!children) {
    return (
      <div className={className + " tool__row"} data-status={status}>
        {row}
      </div>
    );
  }
  return (
    <details
      className={className}
      data-status={status}
      open={failed || running}
      onToggle={onToggle}
    >
      <summary className="tool__row">{row}</summary>
      {hasBody && <div className="tool__body">{children}</div>}
    </details>
  );
}

function attachmentImageUrl(attachment: Attachment): string | null {
  if (attachment.kind !== "image") return null;
  if (attachment.id.startsWith("demo-")) return null;
  const token = readSessionToken();
  const base = `/api/attachments/${encodeURIComponent(attachment.id)}`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

/** What a tool was asked, above what it answered. */
function ToolTexts({ input, result, cut }: { input?: string; result?: string; cut?: boolean }) {
  const labelled = Boolean(input) && Boolean(result);
  return (
    <>
      {labelled && <span className="tool__label">Input</span>}
      {input && <pre className="snippet">{input}</pre>}
      {labelled && <span className="tool__label">Result</span>}
      {result && <pre className="snippet">{result}</pre>}
      {cut && <CutNote />}
    </>
  );
}

/** Renders one transcript turn item, again only when a prop changes. */
export const TranscriptItem = memo(function TranscriptItem({
  item,
  allItems,
  threadId,
  standaloneTool,
  step,
  toolDisplay = "all",
  requestsById,
  onOpenPanel,
  turnOver,
  onStop,
}: {
  item: TurnItem;
  /** The run's items. Only a subagent needs them, for the steps nested in it. */
  allItems?: readonly ThreadItem[];
  threadId?: string;
  standaloneTool?: boolean;
  /** Drawn as one row of a work log: a file edit is a line here and chips below the log. */
  step?: boolean;
  toolDisplay?: ToolDisplayMode;
  requestsById?: ReadonlyMap<string, RequestState>;
  onOpenPanel?(tab?: PanelTab): void;
  turnOver?: boolean;
  onStop?(): void;
}) {
  switch (item.type) {
    case "user_message":
      return (
        <section className="turn turn--user" aria-label="You">
          <div className="turn__body">
            {item.text !== "" && (
              <div className="user-msg-row">
                {item.fromOwner === true && <RememberButton message={item.text} />}
                <div className="user-msg">{item.text}</div>
              </div>
            )}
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
      return <MessageRow item={item} threadId={threadId} />;

    case "reasoning":
      return <ReasoningRow item={item} threadId={threadId} />;

    case "todo_list":
      return (
        <div className="todo" role="list" aria-label="Todo list">
          <div className="todo__head">
            <span>Todo</span>
            <span className="todo__count num">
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
        <section className="plan-card" aria-label="Proposed plan">
          <h3 className="plan-card__title">Proposed plan</h3>
          <div className="card__body prose">{renderProse(item.markdown)}</div>
        </section>
      );

    case "command":
      return <CommandCard item={item} threadId={threadId} turnOver={turnOver} onStop={onStop} />;

    case "file_change": {
      const failure = item.failure ? <pre className="snippet">{item.failure}</pre> : null;
      if (!step) {
        return (
          <>
            <EditedFiles item={item} onOpenPanel={onOpenPanel} />
            {failure}
          </>
        );
      }
      const added = item.changes.filter((change) => change.kind === "add").length;
      const only = item.changes.length === 1 ? item.changes[0] : undefined;
      const verb =
        only === undefined
          ? "Edited"
          : only.kind === "add"
            ? "Created"
            : only.kind === "delete"
              ? "Deleted"
              : only.kind === "rename"
                ? "Renamed"
                : "Edited";
      const target =
        only === undefined
          ? `${item.changes.length} files${added > 0 ? `, ${added} new` : ""}`
          : only.path;
      return (
        <ToolRow
          item={item}
          verb={verb}
          target={target}
          after={only?.diff ? <DiffStat diff={only.diff} /> : undefined}
        >
          {failure}
        </ToolRow>
      );
    }

    case "tool_call": {
      const { inputPreview, resultPreview, resultTruncated, title, toolName } = item;
      return (
        <ToolRow
          item={item}
          verb={toolName}
          target={title === toolName ? "" : title}
          standalone={standaloneTool}
        >
          {inputPreview || resultPreview ? (
            <ToolTexts input={inputPreview} result={resultPreview} cut={resultTruncated} />
          ) : null}
        </ToolRow>
      );
    }

    case "subagent": {
      const nested =
        allItems === undefined ? [] : visibleAgentItems(childrenOf(allItems, item), toolDisplay);
      return (
        <details className="subagent" open={item.status === "running"}>
          <summary className="tool__row">
            <span className="subagent__name">{item.name}</span>
            <span className="subagent__what truncate">{item.description}</span>
            <span className="spacer" />
            {item.status === "running" ? (
              <Spinner label="Working" />
            ) : item.status === "completed" ? (
              <span className="thread-chip thread-chip--ok">Done</span>
            ) : item.status === "failed" ? (
              <span className="thread-chip thread-chip--warn">Failed</span>
            ) : null}
          </summary>
          <div className="subagent__body">
            {item.summary && <p>{item.summary}</p>}
            {nested.map((child) => (
              <TranscriptItem
                key={child.item.id}
                item={child.item}
                allItems={child.item.type === "subagent" ? allItems : undefined}
                threadId={threadId}
                standaloneTool
                toolDisplay={toolDisplay}
                requestsById={requestsById}
                onOpenPanel={onOpenPanel}
                turnOver={turnOver}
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
              <p className="notice__sub">
                Resets {new Date(item.failure.resetsAt).toLocaleString()}
              </p>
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
});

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
