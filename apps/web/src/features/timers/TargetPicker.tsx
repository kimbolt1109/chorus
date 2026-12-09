import type { DotSpriteId, TimerTarget } from "@chorus/core";

import { DotCharacter } from "@/ui/display/DotCharacter";

import { TimerIcon, type TimerIconName } from "./TimerIcon";
import { groupTargets } from "./timersModel";

const GROUP_ICONS: Record<Exclude<TimerTarget["kind"], "thread">, TimerIconName> = {
  team: "team",
  chorus_terminal: "terminal",
  orca_terminal: "terminal",
  console: "window",
};

/** The voice of a target: a thread wears its provider, everything else a plain group disc. */
export function TargetVoice({
  target,
  sprite,
}: {
  target: TimerTarget;
  sprite: DotSpriteId | null;
}) {
  if (target.kind === "thread" && sprite !== null) {
    return <DotCharacter sprite={sprite} size={24} decorative />;
  }
  return (
    <span className="tm-voice tm-voice--group">
      <TimerIcon name={target.kind === "thread" ? "team" : GROUP_ICONS[target.kind]} />
    </span>
  );
}

function subOf(target: TimerTarget): string {
  return [target.project, target.detail].filter((part) => part !== null && part !== "").join(" · ");
}

/** The "Send to" checkbox list, grouped by kind, each row showing whether it is connected. */
export function TargetPicker({
  labelId,
  targets,
  selected,
  spriteFor,
  onToggle,
}: {
  labelId: string;
  targets: readonly TimerTarget[];
  selected: ReadonlySet<string>;
  spriteFor(target: TimerTarget): DotSpriteId | null;
  onToggle(handle: string): void;
}) {
  return (
    <div className="tm-picklist" role="group" aria-labelledby={labelId}>
      {groupTargets(targets).map((group) => (
        <div className="tm-picklist__group" role="group" aria-label={group.label} key={group.kind}>
          <div className="tm-picklist__label" aria-hidden="true">
            {group.label}
          </div>
          {group.targets.map((target) => (
            <button
              type="button"
              role="checkbox"
              aria-checked={selected.has(target.handle)}
              className="tm-pick"
              key={target.handle}
              onClick={() => onToggle(target.handle)}
            >
              <span className="tm-check">
                <TimerIcon name="check" />
              </span>
              <TargetVoice target={target} sprite={spriteFor(target)} />
              <span className="tm-pick__body">
                <span className="tm-pick__title">{target.title}</span>
                <span className="tm-pick__sub">{subOf(target)}</span>
              </span>
              <span className="tm-pick__state">
                <span className={target.connected ? "tm-dot tm-dot--ok" : "tm-dot tm-dot--off"} />
                {target.connected ? "Connected" : "Not connected"}
              </span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
