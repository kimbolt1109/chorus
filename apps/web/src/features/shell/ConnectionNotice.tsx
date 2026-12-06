import { Link } from "@/features/routing/Link";
import { useRoute } from "@/features/routing/useRoute";
import { useConnectionState } from "@/features/sync/useConnectionState";
import { Icon } from "@/ui/icons/Icon";

const messages = {
  reconnecting: "Reconnecting to Chorus…",
  unauthorized: "Reopen Chorus from its launcher",
};

export function ConnectionAnnouncement() {
  const route = useRoute();
  const state = useConnectionState();
  if (route.name === "pair") return null;
  return (
    <div className="sr-only" role="status" aria-label="Connection status" aria-live="polite">
      {state === "reconnecting" || state === "unauthorized" ? messages[state] : null}
    </div>
  );
}

export function ConnectionBanner() {
  const state = useConnectionState();
  if (state !== "reconnecting" && state !== "unauthorized") return null;
  const demo = new URLSearchParams(location.search).has("demo");
  return (
    <div
      className={
        "connection-banner" + (state === "unauthorized" ? " connection-banner--unauthorized" : "")
      }
    >
      <Icon name={state === "unauthorized" ? "alert-circle" : "info"} />
      <span aria-hidden="true">{messages[state]}</span>
      {state === "unauthorized" && !demo && (
        <Link className="btn btn--ghost connection-banner__action" href="/pair">
          Pair this device
        </Link>
      )}
    </div>
  );
}
