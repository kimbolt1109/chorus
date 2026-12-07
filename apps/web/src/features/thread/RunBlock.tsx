import type {
  ModelSelection,
  ProviderEntry,
  RequestState,
  Run,
  ThreadItem,
  ToolDisplayMode,
  TurnItem,
} from "@chorus/core";

import type { PanelTab } from "@/features/panel/Panel";
import { Button } from "@/ui/controls/Button";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";

import { RequestCard } from "./RequestCard";
import { isQuietTool, topLevel, type RunGroup } from "./transcript";
import { TranscriptItem } from "./TranscriptItem";
import { visibleAgentItems } from "./toolDisplay";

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

type Segment = { kind: "tools"; entries: ThreadItem[] } | { kind: "single"; entry: ThreadItem };

function segmentAgentItems(entries: readonly ThreadItem[]): Segment[] {
  const segments: Segment[] = [];
  for (const entry of entries) {
    if (isQuietTool(entry.item)) {
      const last = segments.at(-1);
      if (last?.kind === "tools") last.entries.push(entry);
      else segments.push({ kind: "tools", entries: [entry] });
    } else {
      segments.push({ kind: "single", entry });
    }
  }
  return segments;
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
  const segments = segmentAgentItems(agentItems);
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

      {(agentItems.length > 0 || group.run.checkpointRef !== null) && (
        <div className="run__meta">
          {agentItems.length > 0 && runProvider && (
            <div className="run__agent">
              <ProviderBadge {...badgeForProfile(runProvider.profile)} model={modelLabel} />
            </div>
          )}
          {group.run.checkpointRef !== null && (
            <Button
              variant="ghost"
              icon="rotate-ccw"
              className="run__revert"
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
          )}
        </div>
      )}

      {agentItems.length === 0 && running && (
        <div className="thinking" role="status" aria-label="Agent is working">
          <span className="eq" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>Working…</span>
        </div>
      )}

      {segments.map((segment, index) =>
        segment.kind === "tools" ? (
          <div className="tools" key={"tools-" + (segment.entries[0]?.item.id ?? index)}>
            {segment.entries.map((entry) => (
              <TranscriptItem
                key={entry.item.id}
                item={entry.item}
                allItems={group.items}
                threadId={threadId}
                toolDisplay={toolDisplay}
                requestsById={requestsById}
                onOpenPanel={onOpenPanel}
                onStop={onStop}
              />
            ))}
          </div>
        ) : (
          <TranscriptItem
            key={segment.entry.item.id}
            item={segment.entry.item}
            allItems={group.items}
            threadId={threadId}
            standaloneTool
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
    </section>
  );
}
