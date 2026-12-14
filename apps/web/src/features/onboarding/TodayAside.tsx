import type { ProviderEntry, Timer, UsageSummary } from "@chorus/core";
import { useEffect, useState } from "react";

import { Link } from "@/features/routing/Link";
import { useRpc } from "@/features/sync/useRpc";
import type { RpcClient } from "@/lib/rpc/createRpcClient";

import { groupDigits, timerRemaining, timeUntil } from "./todayModel";

/** The circumference of the 19.5 radius ring in the 44 px box. */
const RING_LENGTH = 122.5;
const TIMERS_SHOWN = 2;
/** A limit fill turns to the warning colour this many points before the owner's cutoff. */
const NEAR_CUTOFF_MARGIN = 10;

/**
 * Loads one RPC answer on arrival. An answer that cannot come (an older server, demo mode) leaves
 * the card out, so Today never shows an empty box or an error for a side card.
 */
function useSideCard<T>(load: (client: RpcClient) => Promise<T>): T | null {
  const { client } = useRpc();
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let live = true;
    load(client).then(
      (next) => {
        if (live) setValue(next);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, load]);
  return value;
}

const loadTimers = (client: RpcClient) => client.call("timers.list", {});
const loadWeek = (client: RpcClient) => client.call("usage.summary", { range: "7d" });

/** Timers that are waiting to fire, soonest first. */
function pendingTimers(timers: readonly Timer[]): Timer[] {
  return timers
    .filter((timer) => timer.state === "scheduled" && timer.fireAt !== null)
    .sort((a, b) => Date.parse(a.fireAt ?? "") - Date.parse(b.fireAt ?? ""))
    .slice(0, TIMERS_SHOWN);
}

function timerWhen(timer: Timer, now: number): string {
  if (timer.trigger.type === "at") return timer.trigger.time;
  return timer.fireAt === null ? "" : timeUntil(timer.fireAt, now);
}

function TimerRing({ remaining }: { remaining: number }) {
  return (
    <svg className="today-ring" viewBox="0 0 44 44" aria-hidden="true">
      <circle className="today-ring__track" cx="22" cy="22" r="19.5" />
      <circle
        className="today-ring__arc"
        cx="22"
        cy="22"
        r="19.5"
        strokeDasharray={RING_LENGTH}
        strokeDashoffset={RING_LENGTH * (1 - remaining)}
      />
    </svg>
  );
}

function TimersCard({ now }: { now: number }) {
  const answer = useSideCard(loadTimers);
  const timers = pendingTimers(answer?.timers ?? []);
  if (timers.length === 0) return null;
  return (
    <section className="today-card today-railcard" aria-labelledby="today-timers">
      <div className="today-railcard__head">
        <h2 id="today-timers">Timers</h2>
        <Link className="today-railcard__link" href="/timers">
          New timer
        </Link>
      </div>
      {timers.map((timer) => (
        <div className="today-timer" key={timer.id}>
          <TimerRing
            remaining={timerRemaining(timer.createdAt, timer.fireAt ?? timer.createdAt, now)}
          />
          <div className="today-timer__text">
            <div className="today-timer__when">{timerWhen(timer, now)}</div>
            <div className="today-item__sub">
              {'"' + timer.message + '" to ' + targetsLabel(timer.targets.length)}
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}

function targetsLabel(count: number): string {
  return count === 1 ? "1 target" : count + " targets";
}

/** The limit closest to being used up, as one line with its bar. */
function busiestLimit(providers: readonly ProviderEntry[]) {
  const lines = providers.flatMap(({ profile, quota }) =>
    (quota?.windows ?? []).map((window) => ({
      label: profile.label + " · " + window.label,
      percent: Math.min(100, Math.max(0, Math.round(window.usedPercent))),
    })),
  );
  return lines.sort((a, b) => b.percent - a.percent)[0];
}

function WeekCard({
  providers,
  cutoffPercent,
}: {
  providers: readonly ProviderEntry[];
  cutoffPercent: number;
}) {
  const summary: UsageSummary | null = useSideCard(loadWeek);
  const totals = summary?.totals;
  if (totals === undefined || totals.totalTokens === 0) return null;
  const share = Math.round((totals.viaChorus.totalTokens / totals.totalTokens) * 100);
  const limit = busiestLimit(providers);
  const value = totals.valueUsd === null ? null : "$" + groupDigits(totals.valueUsd);
  const detail = [
    value === null ? null : value + " at API prices",
    share > 0 ? share + "% through Uriel" : null,
  ].filter((part): part is string => part !== null);
  return (
    <section className="today-card today-railcard" aria-labelledby="today-week">
      <div className="today-railcard__head">
        <h2 id="today-week">This week</h2>
        <Link className="today-railcard__link" href="/usage">
          Usage
        </Link>
      </div>
      <div className="today-timer__text">
        <div className="today-timer__when">{groupDigits(totals.totalTokens) + " tokens"}</div>
        {detail.length > 0 && <div className="today-item__sub">{detail.join(" · ")}</div>}
      </div>
      {limit !== undefined && (
        <div
          className="today-limit"
          data-near={limit.percent >= cutoffPercent - NEAR_CUTOFF_MARGIN || undefined}
        >
          <span>{limit.label}</span>
          <span className="today-limit__pct">{limit.percent + "%"}</span>
          <div className="today-limit__track">
            <div className="today-limit__fill" style={{ width: limit.percent + "%" }} />
          </div>
        </div>
      )}
    </section>
  );
}

/** The 320 px column beside Today: what is scheduled, and what the week has cost. */
export function TodayAside({
  providers,
  cutoffPercent,
  now,
}: {
  providers: readonly ProviderEntry[];
  cutoffPercent: number;
  now: number;
}) {
  return (
    <aside className="today-aside" aria-label="At a glance">
      <TimersCard now={now} />
      <WeekCard providers={providers} cutoffPercent={cutoffPercent} />
    </aside>
  );
}
