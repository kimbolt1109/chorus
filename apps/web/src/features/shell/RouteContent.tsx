import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { useTeamRun } from "@/features/sync/useTeamRun";
import { useThread } from "@/features/sync/useThread";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { EmptyState } from "@/ui/display/EmptyState";

function ThreadPlaceholder({ threadId }: { threadId: string }) {
  const { data, status } = useThread(threadId);
  return (
    <EmptyState
      title={status === "ended" ? "Thread unavailable" : data?.thread.title || "Thread"}
      icon="thread"
      description={
        status === "ended"
          ? "This thread is no longer available."
          : "The conversation will appear here."
      }
    />
  );
}

function TeamPlaceholder({ runId }: { runId: string }) {
  const { data, status } = useTeamRun(runId);
  return (
    <EmptyState
      title={status === "ended" ? "Team run unavailable" : data?.run.goal || "Team run"}
      icon="team"
      description={
        status === "ended"
          ? "This team run is no longer available."
          : "The team workspace will appear here."
      }
    />
  );
}

export function RouteContent({ route, newThread }: { route: Route; newThread(): void }) {
  switch (route.name) {
    case "home":
      return (
        <EmptyState
          title="Start a new thread"
          description="Choose a project and a coding agent."
          icon="thread"
        >
          <Button variant="primary" icon="plus" onClick={newThread}>
            New thread
            <Kbd keys="Mod+N" />
          </Button>
        </EmptyState>
      );
    case "thread":
      return <ThreadPlaceholder threadId={route.threadId} />;
    case "team":
      return <TeamPlaceholder runId={route.runId} />;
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
