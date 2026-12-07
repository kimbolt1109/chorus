import { lazy, Suspense, useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Tabs } from "@/ui/controls/Tabs";
import { EmptyState } from "@/ui/display/EmptyState";

import { DiffTab } from "./DiffTab";
import { FilesTab } from "./FilesTab";
import { PullRequestTab } from "./PullRequestTab";
import { PreviewTab } from "./PreviewTab";
import "./Panel.css";

const TerminalTab = lazy(() =>
  import("./TerminalTab").then(({ TerminalTab }) => ({ default: TerminalTab })),
);

/** What the right panel is showing. */
export type PanelTab = "diff" | "files" | "pr" | "preview" | "terminal";

export function Panel({
  open,
  tab,
  onTab,
  threadId,
  projectId,
  settledRunId,
}: {
  open: boolean;
  tab: PanelTab;
  onTab(tab: PanelTab): void;
  threadId: string | null;
  projectId: string | null;
  settledRunId: string | null;
}) {
  const { client } = useRpc();
  const [diffCount, setDiffCount] = useState<number | undefined>();
  const showTerminal = open && tab === "terminal";
  const [hasOpenedTerminal, setHasOpenedTerminal] = useState(false);
  useEffect(() => {
    if (showTerminal) setHasOpenedTerminal(true);
  }, [showTerminal]);
  const showPreview = open && tab === "preview";
  const [hasOpenedPreview, setHasOpenedPreview] = useState(false);
  useEffect(() => {
    if (showPreview) setHasOpenedPreview(true);
  }, [showPreview]);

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
            count: threadId !== null ? diffCount : undefined,
            panel:
              threadId === null ? (
                <EmptyState
                  title="No thread selected"
                  description="Open a thread to see its changes."
                  icon="branch"
                />
              ) : (
                <DiffTab
                  threadId={threadId}
                  projectId={projectId}
                  client={client}
                  active={open && tab === "diff"}
                  settledRunId={settledRunId}
                  onFileCount={setDiffCount}
                />
              ),
          },
          {
            id: "files",
            label: "Files",
            panel:
              projectId === null && threadId === null ? (
                <EmptyState
                  title="No project selected"
                  description="Open a project or a thread to browse its files."
                  icon="folder"
                />
              ) : (
                <FilesTab projectId={projectId} threadId={threadId} client={client} />
              ),
          },
          {
            id: "pr",
            label: "Pull request",
            panel:
              projectId === null && threadId === null ? (
                <EmptyState
                  title="No project selected"
                  description="Open a project or a thread to see its pull requests."
                  icon="git-pull-request"
                />
              ) : (
                <PullRequestTab
                  projectId={projectId}
                  threadId={threadId}
                  client={client}
                  active={open && tab === "pr"}
                />
              ),
          },
          {
            id: "preview",
            label: "Preview",
            panel: hasOpenedPreview ? (
              <PreviewTab threadId={threadId} client={client} active={showPreview} />
            ) : null,
          },
          {
            id: "terminal",
            label: "Terminal",
            panel:
              showTerminal || hasOpenedTerminal ? (
                <Suspense fallback={<p role="status">Loading terminal…</p>}>
                  <TerminalTab projectId={projectId} threadId={threadId} client={client} />
                </Suspense>
              ) : null,
          },
        ]}
      />
    </div>
  );
}
