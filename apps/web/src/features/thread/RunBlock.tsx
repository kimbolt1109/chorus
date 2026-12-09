import type {
  ModelSelection,
  ProviderEntry,
  RequestState,
  Run,
  ThreadItem,
  ToolDisplayMode,
  TurnItem,
} from "@chorus/core";
import { useId, useState, type ReactNode } from "react";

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

/**
 * The run's user message. Only some adapters emit a `user_message` item; for the
 * rest the message lives in `run.input`, so it is rendered from there. A run that
 * has the item never gets a second copy.
 */
function userMessageEntries(group: RunGroup, visibleItems: readonly ThreadItem[]): ThreadItem[] {
  const emitted = visibleItems.filter((entry) => entry.item.type === "user_message");
  if (emitted.length > 0) return emitted;
  const { text, attachments } = group.run.input;
  if (text.trim() === "" && attachments.length === 0) return [];
  const item: TurnItem = {
    id: `${group.run.id}:input`,
    type: "user_message",
    status: "completed",
    text,
    attachments,
  };
  return [{ runId: group.run.id, item }];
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

/** One run: the person's message, then what the agent did, with nested subagents & grouped tools. */
export function RunBlock({
  group,
  threadId,
  providers,
  fallbackProvider,
  requestsById,
  runRequests,
  busy,
  toolDisplay = "all",
  onRevert,
  onOpenPanel,
  onStop,
}: {
  group: RunGroup;
  threadId: string;
  providers: readonly ProviderEntry[] | undefined;
  fallbackProvider: ProviderEntry | undefined;
  requestsById: ReadonlyMap<string, RequestState>;
  runRequests: readonly RequestState[];
  busy: boolean;
  toolDisplay?: ToolDisplayMode;
  onRevert(run: Run): void;
  onOpenPanel?(tab?: PanelTab): void;
  onStop(): void;
}) {
  const running = group.run.status === "running" || group.run.status === "queued";
  const visibleItems = topLevel(group.items);
  const userMessages = userMessageEntries(group, visibleItems);
  const agentItems = visibleAgentItems(
    visibleItems.filter((entry) => entry.item.type !== "user_message"),
    toolDisplay,
  );
  const segments = segmentAgentItems(agentItems, requestsById);
  const stretches = segments.filter((segment) => segment.kind === "work").length;
  const seconds = stretches === 1 && !running ? runSeconds(group.run) : null;
  const runProvider = resolveRunProvider(providers, group.run.model, fallbackProvider);
  const inlineRequestIds = new Set(
    group.items
      .filter((entry) => entry.item.type === "request")
      .map((entry) => (entry.item.type === "request" ? entry.item.requestId : "")),
  );
  const trailingResolved = runRequests.filter((req) => !inlineRequestIds.has(req.request.id));
  const modelLabel = group.run.model.effort
    ? `${group.run.model.model} · ${group.run.model.effort}`
    : group.run.model.model;

  return (
    <section
      className="run"
      aria-label={running ? "Turn in progress" : `Turn ${group.run.ordinal}`}
    >
      {userMessages.map((entry) => (
        <TranscriptItem item={entry.item} key={entry.item.id} />
      ))}

      {(agentItems.length > 0 || running) && (
        <div className="turn__who">
          {runProvider && <Voice profile={runProvider.profile} size={24} />}
          <span title={modelLabel}>{runProvider?.profile.label ?? "Agent"}</span>
          {running && (
            <span className="turn__working" role="status" aria-label="Agent is working">
              <DotCharacter sprite="uriel" state="speaking" size={16} decorative />
            </span>
          )}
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
                allItems={group.items}
                threadId={threadId}
                step
                toolDisplay={toolDisplay}
                requestsById={requestsById}
                onOpenPanel={onOpenPanel}
                onStop={onStop}
              />
            ))}
          </WorkLog>
        ) : (
          <TranscriptItem
            key={segment.entry.item.id}
            item={segment.entry.item}
            allItems={group.items}
            threadId={threadId}
            toolDisplay={toolDisplay}
            requestsById={requestsById}
            onOpenPanel={onOpenPanel}
            onStop={onStop}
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
}
