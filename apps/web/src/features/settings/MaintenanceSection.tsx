import type {
  ActiveChildProcess,
  MaintenanceDiagnostics,
  PerformanceProfile,
  Preferences,
  ReclaimResult,
} from "@chorus/core";
import { useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { formatBytes } from "@/features/thread/composerMenus";
import { Button } from "@/ui/controls/Button";
import { Switch } from "@/ui/controls/Switch";
import { Badge } from "@/ui/display/Badge";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { GrokBotSetting } from "./GrokBotSetting";

import "./Maintenance.css";

const PROFILES: readonly { value: PerformanceProfile; label: string }[] = [
  { value: "balanced", label: "Balanced" },
  { value: "performance", label: "Performance" },
  { value: "battery", label: "Battery" },
];

function formatUptime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/** Performance profile, database diagnostics, reclaim, live children, recent logs. */
export function MaintenanceSection({
  preferences,
  busy,
  onSave,
}: {
  preferences: Preferences;
  busy: boolean;
  onSave(changes: Partial<Preferences>, failure: string, success?: string): Promise<boolean>;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [diagnostics, setDiagnostics] = useState<MaintenanceDiagnostics | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reclaiming, setReclaiming] = useState(false);
  const [stopping, setStopping] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState(client.state);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    if (connectionState !== "open") return;
    let cancelled = false;
    client
      .call("maintenance.diagnostics", {})
      .then((loaded) => {
        if (!cancelled) {
          setDiagnostics(loaded);
          setLoadError(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : "Could not read diagnostics.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, connectionState]);

  async function reclaim(dryRun: boolean) {
    setReclaiming(true);
    try {
      const result = await client.call("maintenance.reclaim", {
        dryRun,
        pruneEventsOlderThanDays: 30,
      });
      toast({
        kind: "success",
        title: dryRun ? "Dry run complete" : "Space reclaimed",
        message: reclaimMessage(result),
      });
      if (!dryRun) {
        const refreshed = await client.call("maintenance.diagnostics", {});
        setDiagnostics(refreshed);
      }
    } catch (error) {
      toast({
        kind: "danger",
        title: dryRun ? "Could not run the dry run" : "Could not reclaim space",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setReclaiming(false);
    }
  }

  async function stopChild(child: ActiveChildProcess) {
    setStopping(child.id);
    try {
      await client.call("maintenance.stopChild", { kind: child.kind, id: child.id });
      const refreshed = await client.call("maintenance.diagnostics", {});
      setDiagnostics(refreshed);
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not stop " + child.label,
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setStopping(null);
    }
  }

  return (
    <div className="maint">
      <div className="pref">
        <div className="setting__text">
          <div className="setting__label" id="pref-profile-label">
            Performance profile
          </div>
          <div className="setting__help">
            Balanced polls provider quota every minute, Performance every 30 seconds, and Battery
            every three minutes.
          </div>
        </div>
        <div className="seg" role="group" aria-labelledby="pref-profile-label">
          {PROFILES.map((profile) => (
            <button
              key={profile.value}
              type="button"
              disabled={busy}
              aria-pressed={preferences.performanceProfile === profile.value}
              onClick={() =>
                void onSave(
                  { performanceProfile: profile.value },
                  "Could not save the performance profile",
                )
              }
            >
              {profile.label}
            </button>
          ))}
        </div>
      </div>

      <div className="pref pref--single">
        <Switch
          label="Lean team agents"
          description="Workers, reviewers, judges and council voices on Claude Code start without your hooks, plugins and MCP servers, about 500 MB less each. The lead and your own threads keep them."
          checked={preferences.leanTeamAgents}
          disabled={busy}
          onChange={(leanTeamAgents) =>
            void onSave({ leanTeamAgents }, "Could not save lean team agents")
          }
        />
      </div>

      <GrokBotSetting />

      <div className="maint__card" role="group" aria-label="Diagnostics">
        <header className="maint__head">
          <h3>Diagnostics</h3>
          <Button
            variant="ghost"
            icon="refresh"
            onClick={() => {
              client
                .call("maintenance.diagnostics", {})
                .then(setDiagnostics)
                .catch((error: unknown) =>
                  setLoadError(
                    error instanceof Error ? error.message : "Could not read diagnostics.",
                  ),
                );
            }}
          >
            Refresh
          </Button>
        </header>
        {loadError !== null ? (
          <div className="notice notice--danger" role="alert">
            <Icon name="alert-circle" />
            <p>{loadError}</p>
          </div>
        ) : diagnostics === null ? (
          <EmptyState title="Reading diagnostics" icon="clock" />
        ) : (
          <>
            <dl className="maint__stats">
              <div>
                <dt>Database</dt>
                <dd className="num">{formatBytes(diagnostics.dbSizeBytes)}</dd>
              </div>
              <div>
                <dt>Reclaimable</dt>
                <dd className="num">{formatBytes(diagnostics.dbReclaimableBytes)}</dd>
              </div>
              <div>
                <dt>Events</dt>
                <dd className="num">{diagnostics.eventCount.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Uptime</dt>
                <dd className="num">{formatUptime(diagnostics.uptimeSeconds)}</dd>
              </div>
              <div>
                <dt>Memory</dt>
                <dd className="num">{formatBytes(diagnostics.memoryRssBytes)}</dd>
              </div>
            </dl>
            <div className="maint__actions">
              <Button
                variant="secondary"
                disabled={reclaiming}
                loading={reclaiming}
                loadingLabel="Reclaiming…"
                onClick={() => void reclaim(true)}
              >
                Dry run
              </Button>
              <Button
                variant="danger"
                icon="trash"
                disabled={reclaiming}
                onClick={() => void reclaim(false)}
              >
                Reclaim space
              </Button>
            </div>
          </>
        )}
      </div>

      <div className="maint__card" role="group" aria-label="Active child processes">
        <header className="maint__head">
          <h3>Active children</h3>
        </header>
        {diagnostics === null || diagnostics.activeChildren.length === 0 ? (
          <p className="faint">No threads or terminals are running.</p>
        ) : (
          <ul className="maint__children">
            {diagnostics.activeChildren.map((child) => (
              <li key={child.kind + child.id}>
                <Icon name={child.kind === "terminal" ? "terminal" : "thread"} size="sm" />
                <span className="truncate">{child.label}</span>
                <span className="spacer" />
                <Button
                  variant="ghost"
                  loading={stopping === child.id}
                  loadingLabel="Stopping…"
                  aria-label={"Stop " + child.label}
                  onClick={() => void stopChild(child)}
                >
                  Stop
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <details className="maint__card" aria-label="Recent server logs">
        <summary className="maint__head">
          <h3>Recent server logs</h3>
          <Icon name="chevron-right" size="sm" className="tool__chev" />
        </summary>
        {diagnostics === null || diagnostics.recentLogs.length === 0 ? (
          <p className="faint">No log lines yet.</p>
        ) : (
          <ul className="maint__logs">
            {diagnostics.recentLogs.map((entry, index) => (
              <li key={`${entry.t}-${index}`}>
                <time className="num faint">{entry.t.slice(11, 19)}</time>
                <Badge mono>{entry.level}</Badge>
                <span className="maint__log-name truncate">{entry.name}</span>
                <span className="mono truncate">{entry.msg}</span>
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}

function reclaimMessage(result: ReclaimResult): string {
  if (result.dryRun) {
    return `${result.prunedEvents.toLocaleString()} events and ${result.prunedUsageRecords.toLocaleString()} usage rows can be pruned, about ${formatBytes(result.reclaimedBytes)}.`;
  }
  return `${formatBytes(result.reclaimedBytes)} freed; the database is now ${formatBytes(result.afterBytes)}.`;
}
