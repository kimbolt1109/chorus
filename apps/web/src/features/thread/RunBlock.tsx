import type {
  ModelSelection,
  ProviderEntry,
  RequestState,
  Run,
  ThreadItem,
  ToolDisplayMode,
  TurnItem,
} from "@chorus/core";
import { memo, useId, useMemo, useState, type ReactNode } from "react";

import type { PanelTab } from "@/features/panel/Panel";
import { Button } from "@/ui/controls/Button";
import { DotCharacter } from "@/ui/display/DotCharacter";
import { Icon } from "@/ui/icons/Icon";

import { EditedFiles } from "./EditedFiles";
import { RequestCard } from "./RequestCard";
import { topLevel, type RunGroup } from "./transcript";
import { TranscriptItem } from "./TranscriptItem";
import { visibleAgentItems } from "./toolDisplay";
import { Voice } from "./Voice";
import { isWorkItem, runSeconds, workSummary } from "./workLog";

function resolveRunProvider(
  providers: readonly ProviderEntry[] | undefined,
  runModel: ModelSelection,
  fallback: ProviderEntry | undefined,
): ProviderEntry | undefined {
  if (!providers) return fallback;
  return (
    providers.find((entry) => entry.status?.models.some((model) => model.id === runModel.model)) ??
    fallback
  );
}

/** A stretch of steps that folds into one work log, or an item that stands on its own. */
type Segment = { kind: "work"; entries: ThreadItem[] } | { kind: "single"; entry: ThreadItem };

function isResolved(item: TurnItem, requestsById: ReadonlyMap<string, RequestState>): boolean {
  if (item.type !== "request") return false;
  const state = requestsById.get(item.requestId);
  return state !== undefined && state.status !== "open";
}

/**
 * Folds consecutive steps (tool calls, commands, file edits and the receipts of answered requests)
 * into one stretch. A request that is still open lives in the dock, not in the transcript. A
 * stretch with only receipts in it is not work, so its receipts stand alone.
 */
function segmentAgentItems(
  entries: readonly ThreadItem[],
  requestsById: ReadonlyMap<string, RequestState>,
): Segment[] {
  const segments: Segment[] = [];
  for (const entry of entries) {
    const resolved = isResolved(entry.item, requestsById);
    if (entry.item.type === "request" && !resolved) continue;
    if (isWorkItem(entry.item) || resolved) {
      const last = segments.at(-1);
      if (last?.kind === "work") last.entries.push(entry);
      else segments.push({ kind: "work", entries: [entry] });
    } else {
      segments.push({ kind: "single", entry });
    }
  }
  return segments.flatMap((segment): Segment[] =>
    segment.kind === "work" && !segment.entries.some((entry) => isWorkItem(entry.item))
      ? segment.entries.map((entry): Segment => ({ kind: "single", entry }))
      : [segment],
  );
}

/** The message that started the run, or null when it had neither text nor files. */
function runInputItem(run: Run): TurnItem | null {
  const { fromOwner, input } = run;
  const { text, attachments } = input;
  if (text.trim() === "" && attachments.length === 0) return null;
  return {
    id: `${run.id}:input`,
    type: "user_message",
    status: "completed",
    text,
    attachments,
    fromOwner,
  };
}

/**
 * What followed the run's input. Some adapters repeat the input before the agent does anything;
 * that copy is left out. Any other `user_message` was sent during the run and stays at its place.
 */
function withoutRepeatedInput(run: Run, entries: readonly ThreadItem[]): readonly ThreadItem[] {
  const first = entries.find(({ item }) => item.type !== "handoff" && item.type !== "notice");
  return first?.item.type === "user_message" && first.item.text.trim() === run.input.text.trim()
    ? entries.filter((entry) => entry !== first)
    : entries;
}

/** One line that says what the agent did and opens to one line per step. Open until closed. */
function WorkLog({
  summary,
  files,
  children,
}: {
  summary: string;
  files: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const panelId = useId();
  return (
    <>
      <button
        type="button"
        className="worklog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="chevron-down" />
        {summary}
      </button>
      {open && (
        <div className="tools" id={panelId}>
          {children}
        </div>
      )}
      {files}
    </>
  );
}

/**
 * One run: the person's message, then what the agent did, with nested subagents & grouped tools.
 * Drawn again only when a prop changes, so the callbacks must keep their identity.
 */
export const RunBlock = memo(function RunBlock({
  group,
  threadId,
  providers,
  fallbackProvider,
  busy,
  toolDisplay = "all",
  isLast = false,
  onRevert,
  onOpenPanel,
  onStop,
}: {
  group: RunGroup;
  threadId: string;
  providers: readonly ProviderEntry[] | undefined;
  fallbackProvider: ProviderEntry | undefined;
  busy: boolean;
  toolDisplay?: ToolDisplayMode;
  /** The newest turn is always laid out; the page skips the others while they are off screen. */
  isLast?: boolean;
  onRevert(run: Run): void;
  onOpenPanel?(tab?: PanelTab): void;
  /** Left out while another run is at work: Stop would end that one. */
  onStop?(): void;
}) {
  const queued = group.run.status === "queued";
  const running = queued || group.run.status === "running";
  // Stop ends the turn that runs, so a command left over from an earlier turn cannot offer it then.
  const stopCommand = running || !busy ? onStop : undefined;
  const turnOver = !running && group.run.status !== "waiting";
  // Stopping a thread also cancels what is queued. Whatever else ends a waiting run says why itself.
  const neverSent =
    group.run.status === "interrupted" &&
    group.run.startedAt === null &&
    group.run.failure === null;
  const input = useMemo(() => runInputItem(group.run), [group.run]);
  const requestsById = useMemo(
    () => new Map(group.requests.map((state) => [state.request.id, state])),
    [group.requests],
  );
  const entries = visibleAgentItems(
    withoutRepeatedInput(group.run, topLevel(group.items)),
    toolDisplay,
  );
  const answered = entries.some((entry) => entry.item.type !== "user_message");
  const segments = segmentAgentItems(entries, requestsById);
  const stretches = segments.filter((segment) => segment.kind === "work").length;
  const seconds = stretches === 1 && !running ? runSeconds(group.run) : null;
  const runProvider = resolveRunProvider(providers, group.run.model, fallbackProvider);
  const inlineRequestIds = new Set(
    group.items
      .filter((entry) => entry.item.type === "request")
      .map((entry) => (entry.item.type === "request" ? entry.item.requestId : "")),
  );
  const trailingResolved = group.requests.filter(
    (state) => state.status !== "open" && !inlineRequestIds.has(state.request.id),
  );
  const modelLabel = group.run.model.effort
    ? `${group.run.model.model} · ${group.run.model.effort}`
    : group.run.model.model;

  return (
    <section
      className={isLast ? "run" : "run run--earlier"}
      aria-label={
        queued ? "Queued turn" : running ? "Turn in progress" : `Turn ${group.run.ordinal}`
      }
    >
      {input !== null && <TranscriptItem item={input} />}

      {(answered || running) && (
        <div className="turn__who">
          {runProvider && <Voice profile={runProvider.profile} size={24} />}
          <span title={modelLabel}>{runProvider?.profile.label ?? "Agent"}</span>
          {queued && (
            <span className="turn__queued" role="status">
              Queued
            </span>
          )}
          {running && !queued && (
            <span className="turn__working" role="status" aria-label="Agent is working">
              <DotCharacter sprite="uriel" state="speaking" size={16} decorative />
            </span>
          )}
        </div>
      )}

      {neverSent && (
        <div className="notice notice--warning">
          <Icon name="alert-circle" />
          <p>Not sent: the thread was stopped first.</p>
        </div>
      )}

      {segments.map((segment) =>
        segment.kind === "work" ? (
          <WorkLog
            key={"work-" + (segment.entries[0]?.item.id ?? "")}
            summary={workSummary(segment.entries, seconds)}
            files={segment.entries.map((entry) =>
              entry.item.type === "file_change" ? (
                <EditedFiles key={entry.item.id} item={entry.item} onOpenPanel={onOpenPanel} />
              ) : null,
            )}
          >
            {segment.entries.map((entry) => (
              <TranscriptItem
                key={entry.item.id}
                item={entry.item}
                threadId={threadId}
                step
                toolDisplay={toolDisplay}
                requestsById={requestsById}
                onOpenPanel={onOpenPanel}
                turnOver={turnOver}
                onStop={stopCommand}
              />
            ))}
          </WorkLog>
        ) : (
          <TranscriptItem
            key={segment.entry.item.id}
            item={segment.entry.item}
            allItems={segment.entry.item.type === "subagent" ? group.items : undefined}
            threadId={threadId}
            toolDisplay={toolDisplay}
            requestsById={requestsById}
            onOpenPanel={onOpenPanel}
            turnOver={turnOver}
            onStop={stopCommand}
          />
        ),
      )}

      {trailingResolved.map((req) => (
        <RequestCard key={req.request.id} request={req} busy={false} onDecide={() => undefined} />
      ))}

      {group.run.failure && (
        <div className="notice notice--danger" role="alert">
          <Icon name="circle-x" />
          <p>{group.run.failure.message}</p>
        </div>
      )}

      {group.run.checkpointRef !== null && (
        <div className="turn__next">
          <Button
            variant="ghost"
            icon="rotate-ccw"
            className="btn--chip"
            disabled={busy}
            title={
              busy
                ? "Wait for the current turn to finish before reverting"
                : `Revert workspace to before turn ${group.run.ordinal}`
            }
            onClick={() => onRevert(group.run)}
          >
            Revert to before this turn
          </Button>
        </div>
      )}
    </section>
  );
});
