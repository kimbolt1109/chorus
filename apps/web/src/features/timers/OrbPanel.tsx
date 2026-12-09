import type { ProviderEntry, Timer, TimerTarget } from "@chorus/core";
import { useState, type ReactNode, type Ref } from "react";

import { routeHref } from "@/features/routing/routes";
import { DotCharacter } from "@/ui/display/DotCharacter";
import { useToast } from "@/ui/overlays/useToast";

import {
  DEFAULT_QUICK_DELAY_MS,
  QUICK_DELAYS,
  defaultQuickTarget,
  describeOrbTimer,
  orbSummary,
  type NeedsYouItem,
} from "./orbModel";
import { TimerIcon } from "./TimerIcon";
import { TimerRing } from "./TimerRing";
import { formatClock } from "./timeWords";
import { timerWhen } from "./timersModel";
import type { TimersApi } from "./useTimers";
import "./Orb.css";

/** How many timers and waiting items the compact panel lists. */
const UPCOMING_SHOWN = 2;
const NEEDS_SHOWN = 3;

/** A link to the full app. The orb is its own small window, so the app opens in another one. */
function AppLink({
  path,
  className,
  children,
}: {
  path: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <a className={className} href={routeHref(path)} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** The open orb: upcoming timers, a quick timer, and the first things that need the owner. */
export function OrbPanel({
  api,
  upcoming,
  now,
  needs,
  working,
  providers,
  onClose,
  closeRef,
}: {
  api: TimersApi;
  upcoming: readonly Timer[];
  now: number;
  needs: readonly NeedsYouItem[];
  working: number;
  providers: readonly ProviderEntry[];
  onClose(): void;
  closeRef?: Ref<HTMLButtonElement>;
}) {
  const targets = api.targets ?? [];
  return (
    <section className="orb-panel" aria-label="Uriel panel">
      <header className="orb-panel__head">
        <DotCharacter
          sprite="uriel"
          size={28}
          state={working > 0 ? "speaking" : "idle"}
          decorative
        />
        <div>
          <div className="orb-panel__name">Uriel</div>
          <div className="tm-sub">{orbSummary(working, needs.length)}</div>
        </div>
        <span className="tm-spacer" />
        <button
          type="button"
          ref={closeRef}
          className="tm-icon-btn"
          aria-label="Close the panel"
          onClick={onClose}
        >
          <TimerIcon name="down" />
        </button>
      </header>

      <div className="orb-sect">
        <div className="orb-sect__title">
          Upcoming
          <AppLink path="/timers" className="tm-btn tm-btn--quiet tm-btn--chip">
            All timers
          </AppLink>
        </div>
        {upcoming.length === 0 && <p className="tm-sub">Nothing scheduled.</p>}
        {upcoming.slice(0, UPCOMING_SHOWN).map((timer) => (
          <div className="orb-timer" key={timer.id}>
            <TimerRing timer={timer} now={now} />
            <div className="orb-timer__body">
              <div className="tm-when">{timerWhen(timer, now)}</div>
              <div className="tm-sub">{describeOrbTimer(timer, targets, providers)}</div>
            </div>
          </div>
        ))}
      </div>

      <QuickTimer api={api} targets={targets} now={now} />

      {needs.length > 0 && (
        <div className="orb-sect">
          <div className="orb-sect__title">
            Needs you <span className="tm-count">{needs.length}</span>
          </div>
          {needs.slice(0, NEEDS_SHOWN).map((item) => (
            <div className="tm-well" key={item.id}>
              <div className="orb-ask">
                <span className="tm-dot" />
                <span>{item.ask}</span>
              </div>
              <div className="orb-why">{item.why}</div>
              <div className="orb-actions">
                <AppLink path={item.href} className="tm-btn tm-btn--secondary tm-btn--mini">
                  {item.action}
                </AppLink>
              </div>
            </div>
          ))}
          {needs.length > NEEDS_SHOWN && (
            <p className="tm-sub">And {needs.length - NEEDS_SHOWN} more in Uriel.</p>
          )}
        </div>
      )}
    </section>
  );
}

/** A message, a target and a delay: the fastest way to set a timer. */
function QuickTimer({
  api,
  targets,
  now,
}: {
  api: TimersApi;
  targets: readonly TimerTarget[];
  now: number;
}) {
  const toast = useToast();
  const [message, setMessage] = useState("");
  const [pickedTarget, setPickedTarget] = useState<string | null>(null);
  const [delayMs, setDelayMs] = useState(DEFAULT_QUICK_DELAY_MS);
  const usable = targets.filter((target) => target.connected);
  const handle =
    pickedTarget !== null && usable.some((target) => target.handle === pickedTarget)
      ? pickedTarget
      : defaultQuickTarget(targets);
  const target = usable.find((entry) => entry.handle === handle);
  const delay = QUICK_DELAYS.find((entry) => entry.ms === delayMs) ?? QUICK_DELAYS[2];
  const ready = message.trim() !== "" && handle !== null;

  async function set() {
    if (!ready) return;
    const created = await api.create({
      message: message.trim(),
      targets: [handle],
      trigger: { type: "in", delayMs },
    });
    if (created === null) return;
    toast({
      kind: "success",
      title: "Timer set",
      message: `Sends at ${formatClock(now + delayMs)}.`,
    });
    setMessage("");
  }

  return (
    <div className="orb-sect">
      <div className="orb-sect__title">Quick timer</div>
      <input
        className="tm-input"
        value={message}
        aria-label="Message"
        onChange={(event) => setMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void set();
        }}
      />
      <div className="orb-row">
        <PillSelect
          label="Send to"
          text={target?.title ?? "No target"}
          value={handle ?? ""}
          disabled={usable.length === 0}
          onChange={setPickedTarget}
        >
          {usable.map((entry) => (
            <option value={entry.handle} key={entry.handle}>
              {entry.title}
            </option>
          ))}
        </PillSelect>
        <PillSelect
          label="Send after"
          text={delay?.label ?? ""}
          value={String(delayMs)}
          onChange={(value) => setDelayMs(Number(value))}
        >
          {QUICK_DELAYS.map((entry) => (
            <option value={entry.ms} key={entry.ms}>
              {entry.label}
            </option>
          ))}
        </PillSelect>
        <span className="tm-spacer" />
        <button
          type="button"
          className="tm-btn tm-btn--primary tm-btn--mini"
          disabled={!ready || api.busy === "create"}
          onClick={() => void set()}
        >
          Set
        </button>
      </div>
    </div>
  );
}

/** A pill that shows the chosen option and opens the browser's own list over it. */
function PillSelect({
  label,
  text,
  value,
  disabled,
  onChange,
  children,
}: {
  label: string;
  text: string;
  value: string;
  disabled?: boolean;
  onChange(value: string): void;
  children: ReactNode;
}) {
  return (
    <label className="orb-pill">
      <span className="orb-pill__text">{text}</span>
      <TimerIcon name="down" small />
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </label>
  );
}
