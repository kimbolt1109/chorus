import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { TeamView } from "@/features/team/TeamView";
import { ThreadView } from "@/features/thread/ThreadView";
import { platformModifier } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { EmptyState } from "@/ui/display/EmptyState";

export function RouteContent({
  route,
  newThread,
  newThreadShortcut,
}: {
  route: Route;
  newThread(): void;
  newThreadShortcut: string;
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
            aria-keyshortcuts={newThreadShortcut.replace("Mod", platformModifier())}
            onClick={newThread}
          >
            New thread
            <Kbd keys={newThreadShortcut} />
          </Button>
        </EmptyState>
      );
    case "thread":
      return <ThreadView threadId={route.threadId} />;
    case "team":
      return <TeamView runId={route.runId} />;
    case "settings":
      return (
        <EmptyState
          title={route.section || "Settings"}
          description="Chorus preferences will appear here."
          icon="sliders"
        />
      );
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
  return route.name === "thread" || route.name === "team";
}
