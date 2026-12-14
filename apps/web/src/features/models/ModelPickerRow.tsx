import type { Effort } from "@chorus/core";

import { Voice } from "@/features/shell/Voice";
import { Icon } from "@/ui/icons/Icon";

import { effortChoices, type PickerModel } from "./modelPickerModel";
import type { PickerRow } from "./modelPickerRows";

type ModelRowData = Extract<PickerRow, { kind: "model" }>;
type ToggleRowData = Extract<PickerRow, { kind: "toggle" }>;
type HeadingRowData = Extract<PickerRow, { kind: "heading" }>;
type OffRowData = Extract<PickerRow, { kind: "off" }>;

/** A tool that is turned off: one press turns it on, and its models follow once it is checked. */
export function OffToolRow({
  row,
  id,
  active,
  canTurnOn,
  busy,
  onHover,
  onActivate,
}: {
  row: OffRowData;
  id: string;
  active: boolean;
  /** False where no server is connected: the row then says where to turn it on. */
  canTurnOn: boolean;
  busy: boolean;
  onHover(): void;
  onActivate(): void;
}) {
  const where = canTurnOn ? "Press Enter to turn it on." : "Turn it on in Settings, Providers.";
  return (
    <div
      id={id}
      role="option"
      aria-selected={false}
      aria-disabled={canTurnOn ? undefined : true}
      aria-label={`${row.label} is turned off, so its models are hidden. ${where}`}
      className="model-picker__row model-picker__row--off"
      data-active={active || undefined}
      onMouseMove={onHover}
      onClick={canTurnOn ? onActivate : undefined}
    >
      <Voice profile={row.profile} size={18} />
      <span className="model-picker__text">
        <span className="model-picker__title">{row.label}</span>
        <span className="model-picker__sub">
          {canTurnOn ? "Turned off, so its models are hidden" : "Turn it on in Settings, Providers"}
        </span>
      </span>
      {canTurnOn && (
        <button
          type="button"
          tabIndex={-1}
          className="model-picker__turn-on"
          aria-label={`Turn on ${row.label}`}
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            onActivate();
          }}
        >
          {busy ? "Turning on…" : "Turn on"}
        </button>
      )}
    </div>
  );
}

/** The text with the matched characters marked, for what the search found. */
export function Highlighted({ text, positions }: { text: string; positions: readonly number[] }) {
  if (positions.length === 0) return <>{text}</>;
  const matched = new Set(positions);
  const parts: { text: string; on: boolean }[] = [];
  for (let index = 0; index < text.length; index++) {
    const on = matched.has(index);
    const last = parts.at(-1);
    if (last?.on === on) last.text += text.charAt(index);
    else parts.push({ text: text.charAt(index), on });
  }
  return (
    <>
      {parts.map((part, index) =>
        part.on ? (
          <mark key={index} className="model-picker__mark">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

export function HeadingRow({ row }: { row: HeadingRowData }) {
  return (
    <div
      className={
        "model-picker__heading" +
        (row.profile === undefined ? "" : " model-picker__heading--provider")
      }
      role="presentation"
    >
      {row.profile !== undefined && <Voice profile={row.profile} size={18} />}
      <span className="model-picker__heading-text">{row.label}</span>
      {row.count !== undefined && <span className="model-picker__count num">{row.count}</span>}
    </div>
  );
}

export function NoteRow({ text }: { text: string }) {
  return (
    <div className="model-picker__note" role="presentation">
      {text}
    </div>
  );
}

/** A vendor header that opens and closes, or the line that reveals vendors that are not connected. */
export function ToggleRow({
  row,
  id,
  active,
  onHover,
  onActivate,
}: {
  row: ToggleRowData;
  id: string;
  active: boolean;
  onHover(): void;
  onActivate(): void;
}) {
  const isGroup = row.expanded !== null;
  const spoken = isGroup
    ? `${row.label}, ${row.count} models${row.connected ? "" : ", not connected"}, ${
        row.expanded ? "open" : "closed"
      }. Press Enter to ${row.expanded ? "close" : "open"}.`
    : `${row.label}. Press Enter to ${row.reveal ? "hide" : "show"}.`;
  return (
    <div
      id={id}
      role="option"
      aria-selected={false}
      aria-label={spoken}
      className={"model-picker__toggle" + (isGroup ? "" : " model-picker__toggle--reveal")}
      data-active={active || undefined}
      onMouseMove={onHover}
      onClick={onActivate}
    >
      {isGroup && <Icon name={row.expanded ? "chevron-down" : "chevron-right"} size="sm" />}
      <span className="model-picker__toggle-text">{row.label}</span>
      {isGroup && !row.connected && <span className="model-picker__tag">Not connected</span>}
      {isGroup && <span className="model-picker__count num">{row.count}</span>}
    </div>
  );
}

export function CustomRow({
  model,
  id,
  active,
  onHover,
  onActivate,
}: {
  model: string;
  id: string;
  active: boolean;
  onHover(): void;
  onActivate(): void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={false}
      aria-label={`Use ${model} as the model name`}
      className="model-picker__row model-picker__row--custom"
      data-active={active || undefined}
      onMouseMove={onHover}
      onClick={onActivate}
    >
      <Icon name="plus" size="sm" />
      <span className="model-picker__text">
        <span className="model-picker__title">Use “{model}”</span>
        <span className="model-picker__sub">
          As the model name, even if the list does not show it
        </span>
      </span>
    </div>
  );
}

export function ModelRow({
  row,
  id,
  active,
  current,
  effort,
  onHover,
  onChoose,
  onToggleFavorite,
}: {
  row: ModelRowData;
  id: string;
  active: boolean;
  /** This is the model in use now. */
  current: boolean;
  /** The effort Enter would pick: the one on the row's chip bar. */
  effort: Effort | undefined;
  onHover(): void;
  onChoose(model: PickerModel, effort: Effort | undefined): void;
  onToggleFavorite(model: PickerModel): void;
}) {
  const { item } = row;
  const opencode = item.profile.flavor === "opencode";
  const choices = effortChoices(item);
  const vendor = opencode ? item.groupLabel : undefined;
  const effortLine = opencode && choices.length > 0;
  const spoken = [
    item.label,
    row.sub || vendor,
    effortLine ? `${effort ?? "default"} effort` : null,
    row.favorite ? "favourite" : null,
    current ? "in use" : null,
    item.connected ? null : "not connected",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div
      id={id}
      role="option"
      aria-selected={current}
      aria-label={spoken}
      className={`model-picker__row${effortLine ? " model-picker__row--effort-line" : ""}`}
      data-active={active || undefined}
      data-current={current || undefined}
      onMouseMove={onHover}
      onClick={() => onChoose(item, effort)}
    >
      {row.showMark && <Voice profile={item.profile} size={18} />}
      <span className="model-picker__text">
        <span className="model-picker__title">
          <Highlighted text={item.label} positions={row.labelMatches} />
        </span>
        {row.sub !== "" && (
          <span className="model-picker__sub">
            <Highlighted text={row.sub} positions={row.subMatches} />
          </span>
        )}
      </span>
      {choices.length > 0 && (
        <span className="model-picker__efforts" role="group" aria-label="Effort">
          {choices.map((level) => (
            <button
              key={level ?? "default"}
              type="button"
              tabIndex={-1}
              className="model-picker__effort"
              aria-pressed={level === effort}
              aria-label={`${item.label}${vendor === undefined ? "" : `, ${vendor}`}, ${level ?? "default"} effort`}
              onClick={(event) => {
                event.stopPropagation();
                onChoose(item, level);
              }}
            >
              {level ?? "Default"}
            </button>
          ))}
        </span>
      )}
      {current && <Icon name="check" size="sm" />}
      <button
        type="button"
        tabIndex={-1}
        className="model-picker__star"
        aria-pressed={row.favorite}
        aria-label={`${row.favorite ? "Remove" : "Add"} ${item.label} ${row.favorite ? "from" : "to"} favourites`}
        title={row.favorite ? "Remove from favourites" : "Add to favourites"}
        onClick={(event) => {
          event.stopPropagation();
          onToggleFavorite(item);
        }}
      >
        <Icon name={row.favorite ? "star-filled" : "star"} />
      </button>
    </div>
  );
}
