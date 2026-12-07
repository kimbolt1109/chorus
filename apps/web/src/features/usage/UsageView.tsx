import type { UsageHistory, UsageRange } from "@chorus/core";
import { useEffect, useState } from "react";

import { useShortcut } from "@/features/palette/useShortcut";
import { navigate } from "@/features/routing/routes";
import { UsageMeters } from "@/features/shell/UsageMeters";
import { useActivityClock } from "@/features/shell/useActivityClock";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { EditPriceDialog } from "./EditPriceDialog";
import {
  chartBars,
  formatCacheHitRate,
  formatCost,
  formatTokens,
  USAGE_RANGES,
  usageKpis,
} from "./usageModel";
import "./Usage.css";

type UsageTab = "cost" | "tokens" | "limits";

const TAB_KEYS: Record<UsageTab, string> = { cost: "C", tokens: "T", limits: "L" };

/** `/usage`: per-turn history for the selected range, plus the live provider limits. */
export function UsageView() {
  const { client } = useRpc();
  const { data: shell } = useShell();
  const { preferences } = usePreferences();
  const toast = useToast();
  const now = useActivityClock();
  const [range, setRange] = useState<UsageRange>("7d");
  const [tab, setTab] = useState<UsageTab>("cost");
  const [summary, setSummary] = useState<UsageHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [connectionState, setConnectionState] = useState(client.state);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    if (connectionState !== "open") return;
    let cancelled = false;
    setError(null);
    client
      .call("usage.history", { range })
      .then((loaded) => {
        if (!cancelled) setSummary(loaded);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : "Could not read usage history.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, range, attempt, connectionState, preferences.customPrices]);

  useShortcut("C", () => setTab("cost"));
  useShortcut("T", () => setTab("tokens"));
  useShortcut("L", () => setTab("limits"));
  useShortcut("Esc", () => history.back());
  useShortcut("Mod+Shift+1", () => setRange("24h"));
  useShortcut("Mod+Shift+2", () => setRange("7d"));
  useShortcut("Mod+Shift+3", () => setRange("30d"));
  useShortcut("Mod+Shift+4", () => setRange("90d"));

  async function refreshAll() {
    const profiles = (shell?.providers ?? []).filter(
      (entry) => entry.profile.enabled && entry.capabilities.reportsQuota,
    );
    if (profiles.length === 0) {
      navigate("/settings/providers");
      return;
    }
    setRefreshing(true);
    try {
      for (const entry of profiles) {
        await client.call("providers.refreshQuota", { profileId: entry.profile.id });
      }
      toast({ kind: "success", title: "Provider limits refreshed" });
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not refresh provider limits",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setRefreshing(false);
    }
  }

  const kpis = summary === null ? [] : usageKpis(summary);
  const bars = summary === null ? [] : chartBars(summary.byDay);

  return (
    <div className="usage-page">
      <header className="usage-page__head">
        <h2>Usage</h2>
        <span className="spacer" />
        <div className="seg" role="group" aria-label="Usage range">
          {USAGE_RANGES.map((entry) => (
            <button
              key={entry.range}
              type="button"
              aria-pressed={range === entry.range}
              onClick={() => setRange(entry.range)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Usage tab">
          {(["cost", "tokens", "limits"] as UsageTab[]).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={tab === value}
              onClick={() => setTab(value)}
            >
              {value === "cost" ? "Cost" : value === "tokens" ? "Tokens" : "Limits"}
              <Kbd keys={TAB_KEYS[value]} />
            </button>
          ))}
        </div>
      </header>

      {tab === "limits" ? (
        <section className="usage-page__limits" aria-label="Provider limits">
          <div className="usage-page__limits-head">
            <p className="muted">
              Live windows reported by each provider. The router skips a provider whose window is
              past the usage cutoff.
            </p>
            <Button
              variant="secondary"
              icon="refresh"
              loading={refreshing}
              loadingLabel="Refreshing…"
              onClick={() => void refreshAll()}
            >
              Refresh all
            </Button>
          </div>
          <UsageMeters providers={shell?.providers ?? []} now={now} />
        </section>
      ) : error !== null ? (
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
        <div className="usage-page__body">
          <div className="usage-kpis" aria-label="Usage summary">
            {kpis.map((kpi) => (
              <div className="usage-kpi" key={kpi.id}>
                <span className="usage-kpi__label">{kpi.label}</span>
                <strong className="usage-kpi__value num">{kpi.value}</strong>
                <span className="usage-kpi__detail faint">{kpi.detail}</span>
              </div>
            ))}
          </div>

          {tab === "cost" && (
            <section className="usage-page__chart" aria-label="Daily usage">
              <h3>By day</h3>
              {bars.length === 0 ? (
                <p className="faint">No usage recorded in this range.</p>
              ) : (
                <div className="usage-bars">
                  {bars.map((bar) => (
                    <div className="usage-bar" key={bar.day} title={bar.title}>
                      <span className="usage-bar__track">
                        <span className="usage-bar__fill" style={{ height: bar.height + "%" }} />
                      </span>
                      <span className="usage-bar__label faint">{bar.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {tab === "tokens" && (
            <section className="usage-page__models" aria-label="Usage by model">
              <h3>By model</h3>
              {summary.byModel.length === 0 ? (
                <p className="faint">No completed turns in this range.</p>
              ) : (
                <table className="usage-table">
                  <thead>
                    <tr>
                      <th scope="col">Model</th>
                      <th scope="col">Turns</th>
                      <th scope="col">Tokens</th>
                      <th scope="col">Cache</th>
                      <th scope="col">Cost</th>
                      <th scope="col">
                        <span className="sr-only">Pricing</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.byModel.map((row) => (
                      <tr key={row.profileId + row.model}>
                        <th scope="row">
                          <span className="usage-table__model mono">{row.model}</span>
                          <span className="faint">{row.providerKind}</span>
                        </th>
                        <td className="num" data-label="Turns">
                          {row.turns}
                        </td>
                        <td className="num" data-label="Tokens">
                          {formatTokens(row.inputTokens)} / {formatTokens(row.outputTokens)}
                        </td>
                        <td className="num" data-label="Cache">
                          {formatTokens(row.cachedInputTokens)}
                        </td>
                        <td className="num" data-label="Cost">
                          {formatCost(row.estimatedCostUsd)}
                        </td>
                        <td className="usage-table__action">
                          <Button
                            variant="ghost"
                            aria-label={"Edit price for " + row.model}
                            onClick={() => setEditing(row.model)}
                          >
                            Edit price
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          <p className="usage-page__note faint">
            Costs are API-equivalent estimates priced per million tokens, not your subscription
            bill. Cache hit rate is {formatCacheHitRate(summary.cacheHitRate)} of{" "}
            {formatTokens(summary.totalInputTokens)} input tokens.
            <Icon name="info" size="sm" />
          </p>
        </div>
      )}

      {editing !== null && (
        <EditPriceDialog
          model={editing}
          customPrices={preferences.customPrices}
          close={() => setEditing(null)}
        />
      )}
    </div>
  );
}
