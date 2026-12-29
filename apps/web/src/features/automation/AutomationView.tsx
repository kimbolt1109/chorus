import type { WorkflowsTab as WorkflowsTabId } from "@/features/routing/routes";
import { navigate } from "@/features/routing/routes";
import { useAutomation } from "@/features/sync/useAutomation";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { Tabs } from "@/ui/controls/Tabs";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { NeedsYouTab } from "./NeedsYouTab";
import { SchedulesTab } from "./SchedulesTab";
import { WorkflowsTab } from "./WorkflowsTab";
import "./Automation.css";

const TAB_PATH: Record<WorkflowsTabId, string> = {
  queue: "/workflows",
  workflows: "/workflows/workflows",
  schedules: "/workflows/schedules",
};

export function AutomationView({ tab }: { tab?: WorkflowsTabId }) {
  const state = useAutomation();
  const { client } = useRpc();
  const { data: shell } = useShell();
  const toast = useToast();
  const active = tab ?? "queue";

  const data = state.data;
  const openQuestions = data?.questions.filter((question) => question.status === "open") ?? [];

  return (
    <div className="automation">
      <header className="automation__head">
        <div>
          <h1>Workflows</h1>
          <p className="automation__lede">
            Run multi-step workflows, answer what needs you, and schedule recurring prompts.
          </p>
        </div>
      </header>
      {state.status === "resyncing" && (
        <div className="notice notice--warning" role="status">
          <Icon name="refresh" />
          <p>Reconnecting to the automation stream…</p>
        </div>
      )}
      {data === null ? (
        <EmptyState
          title={state.status === "ended" ? "Automation is unavailable" : "Loading workflows"}
          description={
            state.status === "ended"
              ? "Reconnect to the server and open this page again."
              : "Reading workflows, schedules and open questions from the server."
          }
          icon="play"
        />
      ) : (
        <Tabs
          label="Automation"
          value={active}
          onChange={(id) => navigate(TAB_PATH[id as WorkflowsTabId] ?? "/workflows")}
          items={[
            {
              id: "queue",
              label: "Needs you",
              count: openQuestions.length > 0 ? openQuestions.length : undefined,
              panel: (
                <NeedsYouTab
                  questions={data.questions}
                  runs={data.runs}
                  client={client}
                  toast={toast}
                />
              ),
            },
            {
              id: "workflows",
              label: "Workflows",
              count: data.workflows.length > 0 ? data.workflows.length : undefined,
              panel: (
                <WorkflowsTab
                  workflows={data.workflows}
                  runs={data.runs}
                  projects={shell?.projects ?? []}
                  providers={shell?.providers ?? []}
                  client={client}
                  toast={toast}
                />
              ),
            },
            {
              id: "schedules",
              label: "Scheduled tasks",
              count: data.schedules.length > 0 ? data.schedules.length : undefined,
              panel: (
                <SchedulesTab
                  schedules={data.schedules}
                  deliveries={data.deliveries}
                  threads={shell?.threads ?? []}
                  projects={shell?.projects ?? []}
                  providers={shell?.providers ?? []}
                  client={client}
                  toast={toast}
                />
              ),
            },
          ]}
        />
      )}
    </div>
  );
}
