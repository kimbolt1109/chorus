import type { ProviderEntry, Timer, TimerTarget } from "@chorus/core";
import { useEffect, useMemo, useRef, useState } from "react";

import { useShell } from "@/features/sync/useShell";
import { useToast } from "@/ui/overlays/useToast";

import { NewTimerForm } from "./NewTimerForm";
import { HistoryRow, NeedsLookRow, UpcomingRow } from "./TimerRows";
import { describeOutcome, describeTimer, deliveryRows, groupTimers } from "./timersModel";
import { useNow } from "./useNow";
import { useTimers, type TimersApi } from "./useTimers";
import "./TimersShared.css";
import "./TimersPage.css";

/** `/timers`: what is scheduled, what needs a look, what was sent, and the form for a new one. */
export function TimersPage() {
  const api = useTimers();
  const { data: shell } = useShell();
  const now = useNow(15_000);
  const groups = useMemo(() => groupTimers(api.timers ?? []), [api.timers]);
  const targets = useMemo(() => api.targets ?? [], [api.targets]);
  const providers = useMemo(() => shell?.providers ?? [], [shell]);
  const loading = api.timers === null && api.error === null;

  return (
    <div className="tm-scroll tm-root">
      <div className="tm-page">
        <div className="tm-head">
          <h1 className="tm-title">Timers</h1>
          <CancelAll api={api} count={groups.upcoming.length} />
        </div>

        <div className="tm-layout">
          <div className="tm-col">
            {api.error !== null && (
              <div className="tm-callout" role="alert">
                <span>Could not read the timers. {api.error}</span>
                <button
                  type="button"
                  className="tm-btn tm-btn--quiet tm-btn--chip"
                  onClick={() => void api.refresh()}
                >
                  Try again
                </button>
              </div>
            )}
            <UpcomingBlock
              api={api}
              timers={groups.upcoming}
              targets={targets}
              providers={providers}
              loading={loading}
            />
            {groups.needsLook.length > 0 && (
              <section className="tm-card tm-block" aria-labelledby="tm-look-heading">
                <h2 className="tm-block__head" id="tm-look-heading">
                  Needs a look <span className="tm-count">{groups.needsLook.length}</span>
                </h2>
                {groups.needsLook.map((timer) => (
                  <NeedsLookRow
                    key={timer.id}
                    timer={timer}
                    now={now}
                    rows={deliveryRows(timer, targets)}
                    busy={api.busy === timer.id}
                    onRetry={() => void api.retry(timer)}
                    onFocusTarget={(handle) => void api.focusTarget(handle)}
                  />
                ))}
              </section>
            )}
            {groups.history.length > 0 && (
              <section className="tm-card tm-block" aria-labelledby="tm-history-heading">
                <h2 className="tm-block__head" id="tm-history-heading">
                  History
                </h2>
                {groups.history.map((timer) => (
                  <HistoryRow
                    key={timer.id}
                    timer={timer}
                    now={now}
                    outcome={describeOutcome(timer, targets)}
                  />
                ))}
              </section>
            )}
          </div>
          <NewTimerForm api={api} shell={shell} />
        </div>
      </div>
    </div>
  );
}

/** The scheduled timers. It alone ticks every second, so the rest of the page stays still. */
function UpcomingBlock({
  api,
  timers,
  targets,
  providers,
  loading,
}: {
  api: TimersApi;
  timers: Timer[];
  targets: readonly TimerTarget[];
  providers: readonly ProviderEntry[];
  loading: boolean;
}) {
  const now = useNow(1_000, timers.length > 0);
  return (
    <section className="tm-card tm-block" aria-labelledby="tm-upcoming-heading">
      <h2 className="tm-block__head" id="tm-upcoming-heading">
        Upcoming {timers.length > 0 && <span className="tm-count">{timers.length}</span>}
      </h2>
      {timers.length === 0 && (
        <p className="tm-empty">
          {loading ? "Reading your timers…" : "Nothing is scheduled. Set a timer on the right."}
        </p>
      )}
      {timers.map((timer) => (
        <UpcomingRow
          key={timer.id}
          timer={timer}
          now={now}
          description={describeTimer(timer, targets, providers, now)}
          busy={api.busy === timer.id}
          onSendNow={() => void api.sendScheduledNow(timer)}
          onCancel={() => void api.cancel(timer)}
        />
      ))}
    </section>
  );
}

/** "Cancel all" asks first, in place: no browser dialog. */
function CancelAll({ api, count }: { api: TimersApi; count: number }) {
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  // The last scheduled timer firing or being cancelled elsewhere ends the question.
  useEffect(() => {
    if (count === 0) setAsking(false);
  }, [count]);

  if (count === 0) return null;

  function close() {
    setAsking(false);
    requestAnimationFrame(() => opener.current?.focus());
  }

  async function confirm() {
    const cancelled = await api.cancelAll();
    setAsking(false);
    if (cancelled !== null) {
      toast({
        kind: "success",
        title: cancelled === 1 ? "Cancelled 1 timer" : `Cancelled ${cancelled} timers`,
      });
    }
    requestAnimationFrame(() => opener.current?.focus());
  }

  if (!asking) {
    return (
      <button
        type="button"
        ref={opener}
        className="tm-btn tm-btn--quiet"
        onClick={() => setAsking(true)}
      >
        Cancel all
      </button>
    );
  }
  return (
    <div
      className="tm-confirm"
      role="group"
      aria-label="Cancel all timers"
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    >
      <span className="tm-confirm__ask">
        Cancel {count === 1 ? "the scheduled timer" : `all ${count} scheduled timers`}?
      </span>
      <button
        type="button"
        className="tm-btn tm-btn--secondary tm-btn--mini"
        autoFocus
        onClick={close}
      >
        Keep them
      </button>
      <button
        type="button"
        className="tm-btn tm-btn--danger tm-btn--mini"
        disabled={api.busy === "cancelAll"}
        onClick={() => void confirm()}
      >
        Cancel timers
      </button>
    </div>
  );
}
