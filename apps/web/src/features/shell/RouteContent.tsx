import type { ShellSnapshot } from "@chorus/core";

import type { PanelTab } from "@/features/panel/Panel";
import { AutomationView } from "@/features/automation/AutomationView";
import { CouncilList } from "@/features/council/CouncilList";
import { CouncilRoom } from "@/features/council/CouncilRoom";
import { GettingStarted } from "@/features/onboarding/GettingStarted";
import { PairView } from "@/features/pair/PairView";
import { LayersView } from "@/features/layers/LayersView";
import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { SettingsView } from "@/features/settings/SettingsView";
import { TeamView } from "@/features/team/TeamView";
import { ThreadView } from "@/features/thread/ThreadView";
import { TimersPage } from "@/features/timers/TimersPage";
import { WidgetPage } from "@/features/timers/WidgetPage";
import { UsageView } from "@/features/usage/UsageView";
import { EmptyState } from "@/ui/display/EmptyState";

export function RouteContent({
  route,
  shell,
  newThread,
  newThreadShortcut,
  addProject,
  onOpenPanel,
}: {
  route: Route;
  shell: ShellSnapshot | null;
  newThread(): void;
  newThreadShortcut: string;
  addProject(): void;
  onOpenPanel?(tab?: PanelTab): void;
}) {
  switch (route.name) {
    case "home":
      return (
        <GettingStarted
          shell={shell}
          newThread={newThread}
          newThreadShortcut={newThreadShortcut}
          addProject={addProject}
        />
      );
    case "thread":
      return (
        <ThreadView key={route.threadId} threadId={route.threadId} onOpenPanel={onOpenPanel} />
      );
    case "team":
      return <TeamView key={route.runId} runId={route.runId} />;
    case "workflows":
      return <AutomationView tab={route.tab} />;
    case "usage":
      return <UsageView />;
    case "council":
      return <CouncilList />;
    case "councilRoom":
      return (
        <CouncilRoom key={route.councilId} councilId={route.councilId} onOpenPanel={onOpenPanel} />
      );
    case "layers":
      return <LayersView />;
    case "timers":
      return <TimersPage />;
    case "widget":
      return <WidgetPage />;
    case "settings":
      return <SettingsView section={route.section} />;
    case "pair":
      return <PairView code={route.code} />;
    case "components":
      return null;
    case "notFound":
      return (
        <EmptyState title="Page not found" icon="circle-x">
          <Link className="nav-item route-home" href="/">
            Back to Uriel
          </Link>
        </EmptyState>
      );
  }
}

/** Routes whose content fills the outlet height instead of centring an empty state. */
export function fillsOutlet(route: Route): boolean {
  return (
    route.name === "thread" ||
    route.name === "team" ||
    route.name === "workflows" ||
    route.name === "usage" ||
    route.name === "council" ||
    route.name === "councilRoom" ||
    route.name === "layers" ||
    route.name === "timers" ||
    route.name === "settings"
  );
}
