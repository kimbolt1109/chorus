import type { UsageSummary, UsageSummaryRange } from "@chorus/core";
import { useEffect, useState } from "react";

import { useShortcut } from "@/features/palette/useShortcut";
import { useActivityClock } from "@/features/shell/useActivityClock";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { Button } from "@/ui/controls/Button";
import { EmptyState } from "@/ui/display/EmptyState";
import { useToast } from "@/ui/overlays/useToast";

import { EditPriceDialog } from "./EditPriceDialog";
import { UsageBreakdown } from "./UsageBreakdown";
import { UsageDays } from "./UsageDays";
import { UsageFoot } from "./UsageFoot";
import { UsageHero } from "./UsageHero";
import { UsageTools } from "./UsageTools";
import { localDateKey, USAGE_RANGES } from "./usageModel";
import "./Usage.css";

/** `/usage`: what each tool spent on this PC for the chosen range, read from `usage.summary`. */
export function UsageView() {
  const { client } = useRpc();
  const { data: shell } = useShell();
  const { preferences } = usePreferences();
  const toast = useToast();
  const now = useActivityClock();
  const [range, setRange] = useState<UsageSummaryRange>("7d");
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [connectionState, setConnectionState] = useState(client.state);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    if (connectionState !== "open") return;
    let cancelled = false;
    setError(null);
    client
      .call("usage.summary", { range })
      .then((loaded) => {
        if (!cancelled) setSummary(loaded);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : "Could not read usage.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, range, attempt, connectionState, preferences.customPrices]);

  // A rescan runs in the background; keep reading the summary until it reports it is done.
  const scanning = summary?.scan.running === true;
  useEffect(() => {
    if (!scanning) return;
    const timer = window.setTimeout(() => setAttempt((n) => n + 1), 2_000);
    return () => window.clearTimeout(timer);
  }, [scanning, summary]);

  useShortcut("Esc", () => history.back());
  useShortcut("Mod+Shift+1", () => setRange("today"));
  useShortcut("Mod+Shift+2", () => setRange("7d"));
  useShortcut("Mod+Shift+3", () => setRange("30d"));
  useShortcut("Mod+Shift+4", () => setRange("90d"));

  async function rescan() {
    setRescanning(true);
    try {
      await client.call("usage.rescan", {});
      setAttempt((n) => n + 1);
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not rescan usage",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setRescanning(false);
    }
  }

  return (
    <div className="usage-scroll">
      <div className="usage-page">
        <header className="usage-page__head">
          <h1 className="usage-page__title">Usage</h1>
          <div className="usage-range" role="group" aria-label="Period">
            {USAGE_RANGES.map((entry) => (
              <button
                key={entry.range}
                type="button"
                className="usage-range__item"
                aria-pressed={range === entry.range}
                onClick={() => setRange(entry.range)}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </header>

        {error !== null ? (
          <EmptyState title="Can't read usage" description={error} icon="alert-circle">
            <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </EmptyState>
        ) : summary === null ? (
          <div
            className="skeleton"
            style={{ height: 220 }}
            aria-busy="true"
            aria-label="Loading usage"
          />
        ) : (
          <>
            <UsageHero summary={summary} />
            <UsageTools summary={summary} providers={shell?.providers ?? []} now={now} />
            <UsageDays summary={summary} todayKey={localDateKey(now)} />
            <UsageBreakdown
              summary={summary}
              projects={shell?.projects ?? []}
              onSetPrice={setEditing}
            />
            <UsageFoot
              summary={summary}
              now={now}
              rescanning={rescanning}
              onRescan={() => void rescan()}
            />
          </>
        )}

        {editing !== null && (
          <EditPriceDialog
            model={editing}
            customPrices={preferences.customPrices}
            close={() => setEditing(null)}
          />
        )}
      </div>
    </div>
  );
}
