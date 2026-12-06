import { Link } from "@/features/routing/Link";
import type { Route } from "@/features/routing/routes";
import { useTeamRun } from "@/features/sync/useTeamRun";
import { useThread } from "@/features/sync/useThread";
import { platformModifier } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { EmptyState } from "@/ui/display/EmptyState";

function ThreadPlaceholder({ threadId }: { threadId: string }) {
  const { data, endReason } = useThread(threadId);
  return (
    <EmptyState
      title={endReason === "removed" ? "Thread unavailable" : data?.thread.title || "Thread"}
      icon="thread"
      description={
        endReason === "removed"
          ? "This thread is no longer available."
          : endReason === "error"
            ? "Can't load this thread right now. Retrying…"
            : endReason === "closed"
              ? "The thread connection closed."
              : "The conversation will appear here."
      }
    />
  );
}

function TeamPlaceholder({ runId }: { runId: string }) {
  const { data, endReason } = useTeamRun(runId);
  return (
    <EmptyState
      title={endReason === "removed" ? "Team run unavailable" : data?.run.goal || "Team run"}
      icon="team"
      description={
        endReason === "removed"
          ? "This team run is no longer available."
          : endReason === "error"
            ? "Can't load this team run right now. Retrying…"
            : endReason === "closed"
              ? "The team run connection closed."
              : "The team workspace will appear here."
      }
    />
  );
}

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
