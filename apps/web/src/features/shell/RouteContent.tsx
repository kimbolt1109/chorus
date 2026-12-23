import type { ShellSnapshot } from "@chorus/core";

import type { PanelTab } from "@/features/panel/Panel";
import { GettingStarted } from "@/features/onboarding/GettingStarted";
import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { ThreadView } from "@/features/thread/ThreadView";
import { EmptyState } from "@/ui/display/EmptyState";

import {
  AutomationView,
  CouncilList,
  CouncilRoom,
  LayersView,
  PairView,
  PlaybookView,
  SettingsView,
  TeamView,
  TimersPage,
  UsageView,
  WidgetPage,
} from "./lazyRoutes";
import { RouteBoundary } from "./RouteBoundary";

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
      return (
        <RouteBoundary key={route.name} label="Loading team run">
          <TeamView key={route.runId} runId={route.runId} />
        </RouteBoundary>
      );
    case "workflows":
      return (
        <RouteBoundary key={route.name} label="Loading workflows">
          <AutomationView tab={route.tab} />
        </RouteBoundary>
      );
    case "usage":
      return (
        <RouteBoundary key={route.name} label="Loading usage">
          <UsageView />
        </RouteBoundary>
      );
    case "council":
      return (
        <RouteBoundary key={route.name} label="Loading the councils">
          <CouncilList />
        </RouteBoundary>
      );
    case "councilRoom":
      return (
        <RouteBoundary key={route.name} label="Loading the council">
          <CouncilRoom
            key={route.councilId}
            councilId={route.councilId}
            onOpenPanel={onOpenPanel}
          />
        </RouteBoundary>
      );
    case "layers":
      return (
        <RouteBoundary key={route.name} label="Loading the layers">
          <LayersView />
        </RouteBoundary>
      );
    case "playbook":
      return (
        <RouteBoundary key={route.name} label="Loading the playbook">
          <PlaybookView />
        </RouteBoundary>
      );
    case "timers":
      return (
        <RouteBoundary key={route.name} label="Loading timers">
          <TimersPage />
        </RouteBoundary>
      );
    case "widget":
      return (
        <RouteBoundary key={route.name} label="Loading the timer widget">
          <WidgetPage />
        </RouteBoundary>
      );
    case "settings":
      return (
        <RouteBoundary key={route.name} label="Loading settings">
          <SettingsView section={route.section} />
        </RouteBoundary>
      );
    case "pair":
      return (
        <RouteBoundary key={route.name} label="Pairing this device">
          <PairView code={route.code} />
        </RouteBoundary>
      );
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
    route.name === "playbook" ||
    route.name === "timers" ||
    route.name === "settings"
  );
}
