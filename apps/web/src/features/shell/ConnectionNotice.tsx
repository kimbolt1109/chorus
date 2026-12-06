import { useConnectionState } from "@/features/sync/useConnectionState";
import { Icon } from "@/ui/icons/Icon";

const messages = {
  reconnecting: "Reconnecting to Chorus…",
  unauthorized: "Reopen Chorus from its launcher",
};

export function ConnectionAnnouncement() {
  const state = useConnectionState();
  return (
    <div className="sr-only" role="status" aria-label="Connection status" aria-live="polite">
      {state === "reconnecting" || state === "unauthorized" ? messages[state] : null}
    </div>
  );
}

export function ConnectionBanner() {
  const state = useConnectionState();
  if (state !== "reconnecting" && state !== "unauthorized") return null;
  return (
    <div
      className={
        "connection-banner" + (state === "unauthorized" ? " connection-banner--unauthorized" : "")
      }
      aria-hidden="true"
    >
      <Icon name={state === "unauthorized" ? "alert-circle" : "info"} />
      {messages[state]}
    </div>
  );
}
