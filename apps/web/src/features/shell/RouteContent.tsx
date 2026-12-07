import type { PanelTab } from "@/features/panel/Panel";
import { AutomationView } from "@/features/automation/AutomationView";
import { PairView } from "@/features/pair/PairView";
import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { SettingsView } from "@/features/settings/SettingsView";
import { TeamView } from "@/features/team/TeamView";
import { ThreadView } from "@/features/thread/ThreadView";
import { UsageView } from "@/features/usage/UsageView";
import { ariaKeyShortcuts } from "@/lib/keybindings";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { EmptyState } from "@/ui/display/EmptyState";

export function RouteContent({
  route,
  newThread,
  newThreadShortcut,
  onOpenPanel,
}: {
  route: Route;
  newThread(): void;
  newThreadShortcut: string;
  onOpenPanel?(tab?: PanelTab): void;
}) {
  switch (route.name) {
    case "home":
      return (
        <EmptyState
          title="Start a new thread"
          description="Choose a project and a coding agent."
          icon="thread"
        >
          <Button
            variant="primary"
            icon="plus"
            aria-keyshortcuts={ariaKeyShortcuts(newThreadShortcut)}
            onClick={newThread}
          >
            New thread
            {newThreadShortcut !== "" && <Kbd keys={newThreadShortcut} />}
          </Button>
        </EmptyState>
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
            Back to Chorus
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
    route.name === "settings"
  );
}
