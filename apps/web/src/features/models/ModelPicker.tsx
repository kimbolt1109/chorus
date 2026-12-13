import type { Effort, ModelSelection, ProviderEntry, ProviderProfile } from "@chorus/core";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { platformModifier } from "@/lib/keyboard";
import { Icon } from "@/ui/icons/Icon";

import {
  listCheckingTools,
  listOffTools,
  listPickerModels,
  nextEffort,
  selectionFor,
  startingEffort,
  type PickerModel,
} from "./modelPickerModel";
import {
  buildPickerRows,
  isNavigableRow,
  type NavigableRow,
  type PickerInput,
} from "./modelPickerRows";
import { CustomRow, HeadingRow, ModelRow, NoteRow, OffToolRow, ToggleRow } from "./ModelPickerRow";
import { panelPosition, type PanelPosition } from "./panelPosition";
import { useModelUse } from "./useModelUse";
import { useTurnOnTool } from "./useTurnOnTool";
import "./ModelPicker.css";

export interface ModelPickerTriggerProps {
  ref: Ref<HTMLButtonElement>;
  onClick(): void;
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void;
  "aria-haspopup": "dialog";
  "aria-expanded": boolean;
  "aria-controls": string | undefined;
  disabled: boolean;
}

type CloseReason = "select" | "escape" | "toggle";

function samePosition(a: PanelPosition | null, b: PanelPosition): boolean {
  return (
    a !== null &&
    a.left === b.left &&
    a.width === b.width &&
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.maxHeight === b.maxHeight
  );
}

/**
 * The one model picker: a searchable list with favourites and recents on top, then every model by
 * tool and vendor. The caller draws the trigger (a composer pill, a form field) and hears the pick.
 */
export function ModelPicker({
  providers,
  value,
  onSelect,
  trigger,
  placement = "below",
  disabled = false,
  profileIds,
  customProfileId,
  emptyText = "No tool lists a model yet.",
  returnFocus,
  className,
}: {
  providers: readonly ProviderEntry[] | undefined;
  /** The model in use: marked in the list, and where the list starts. */
  value: { profileId: string; model: ModelSelection } | null;
  onSelect(profileId: string, model: ModelSelection): void;
  trigger(props: ModelPickerTriggerProps): ReactNode;
  placement?: "above" | "below";
  disabled?: boolean;
  /** Offer only these tools' models. */
  profileIds?: readonly string[];
  /** When set, text that matches no model can be used as a model name on this tool. */
  customProfileId?: string;
  emptyText?: string;
  /** Where focus goes after a pick or Escape; the trigger when omitted. */
  returnFocus?(): void;
  className?: string;
}) {
  const panelId = useId();
  const listId = `${panelId}-list`;
  const hintId = `${panelId}-hint`;
  const modelUse = useModelUse();
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState<ReadonlyMap<string, Effort | undefined>>(() => new Map());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [position, setPosition] = useState<PanelPosition | null>(null);
  const [openedAt, setOpenedAt] = useState(0);
  const turnOn = useTurnOnTool();
  const [turningOn, setTurningOn] = useState<ReadonlySet<string>>(() => new Set());
  const [turnOnError, setTurnOnError] = useState<string | null>(null);

  const profileKey = profileIds?.join("\u0000");
  const only = useMemo(() => profileKey?.split("\u0000"), [profileKey]);
  const selected = useMemo(
    () => (value === null ? null : { profileId: value.profileId, model: value.model.model }),
    [value],
  );
  const allowCustom = customProfileId !== undefined;
  const models = useMemo(
    () => (open ? listPickerModels(providers, only) : []),
    [open, providers, only],
  );
  const offTools = useMemo(
    () => (open ? listOffTools(providers, only) : []),
    [open, providers, only],
  );
  const checkingTools = useMemo(
    () => (open ? listCheckingTools(providers, only) : []),
    [open, providers, only],
  );
  const { favorites, recents } = modelUse;

  function inputFor(nextQuery: string, nextFlipped: ReadonlySet<string>, now: number): PickerInput {
    return {
      models,
      favorites,
      recents,
      nowMs: now,
      selected,
      query: nextQuery,
      flipped: nextFlipped,
      allowCustom,
    };
  }

  const rows = useMemo(
    () =>
      open
        ? buildPickerRows({
            models,
            favorites,
            recents,
            nowMs: openedAt,
            selected,
            query,
            flipped,
            allowCustom,
            offTools,
            checkingTools,
          })
        : [],
    [
      open,
      models,
      favorites,
      recents,
      openedAt,
      selected,
      query,
      flipped,
      allowCustom,
      offTools,
      checkingTools,
    ],
  );
  const nav = useMemo(() => rows.filter(isNavigableRow), [rows]);
  const activeIndex = Math.max(
    0,
    nav.findIndex((row) => row.key === activeKey),
  );
  const activeRow = nav[activeIndex];
  const optionId = (row: NavigableRow) => `${panelId}-opt-${nav.indexOf(row)}`;

  function isCurrent(model: PickerModel): boolean {
    return (
      selected !== null && selected.profileId === model.profile.id && selected.model === model.id
    );
  }

  function effortFor(model: PickerModel): Effort | undefined {
    return pending.has(model.key) ? pending.get(model.key) : startingEffort(model, value);
  }

  function show() {
    if (disabled) return;
    const now = Date.now();
    const none = new Set<string>();
    const start = buildPickerRows({
      ...inputFor("", none, now),
      models: listPickerModels(providers, only),
    });
    const current = start.find((row) => row.kind === "model" && isCurrent(row.item));
    setQuery("");
    setFlipped(none);
    setPending(new Map());
    setOpenedAt(now);
    setActiveKey(current?.key ?? null);
    setPosition(null);
    setOpen(true);
  }

  function close(reason: CloseReason) {
    setOpen(false);
    if (reason === "select" || reason === "escape") {
      if (returnFocus !== undefined) returnFocus();
      else triggerRef.current?.focus();
    }
  }

  function choose(model: PickerModel, effort: Effort | undefined) {
    close("select");
    onSelect(model.profile.id, selectionFor(model, effort));
    modelUse.recordUse({ profileId: model.profile.id, model: model.id });
  }

  function flip(key: string) {
    setFlipped((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  function turnOnTool(profile: ProviderProfile) {
    if (turnOn === null || turningOn.has(profile.id)) return;
    setTurnOnError(null);
    setTurningOn((previous) => new Set(previous).add(profile.id));
    turnOn(profile)
      .catch((failure: unknown) => {
        const reason = failure instanceof Error ? failure.message : "try again";
        setTurnOnError(`Could not turn on ${profile.label}: ${reason}`);
      })
      .finally(() => {
        setTurningOn((previous) => {
          const next = new Set(previous);
          next.delete(profile.id);
          return next;
        });
      });
  }

  function activate(row: NavigableRow | undefined) {
    if (row === undefined) return;
    if (row.kind === "toggle") flip(row.toggleKey);
    else if (row.kind === "off") turnOnTool(row.profile);
    else if (row.kind === "custom") {
      if (customProfileId === undefined) return;
      close("select");
      onSelect(customProfileId, { model: row.model });
    } else choose(row.item, effortFor(row.item));
  }

  function toggleFavorite(model: PickerModel) {
    modelUse.toggleFavorite({ profileId: model.profile.id, model: model.id });
  }

  function cycleEffort(model: PickerModel) {
    setPending((previous) => new Map(previous).set(model.key, nextEffort(model, effortFor(model))));
  }

  function moveTo(index: number) {
    if (nav.length === 0) return;
    setActiveKey(nav[Math.max(0, Math.min(nav.length - 1, index))]?.key ?? null);
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const chord = event.ctrlKey || event.metaKey;
    if (chord && event.key.toLowerCase() === "d") {
      event.preventDefault();
      if (activeRow?.kind === "model") toggleFavorite(activeRow.item);
      return;
    }
    if (chord || event.altKey) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        if (nav.length === 0) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        moveTo((activeIndex + step + nav.length) % nav.length);
        return;
      }
      case "PageDown":
      case "PageUp":
        event.preventDefault();
        moveTo(activeIndex + (event.key === "PageDown" ? 8 : -8));
        return;
      case "Home":
      case "End":
        event.preventDefault();
        moveTo(event.key === "Home" ? 0 : nav.length - 1);
        return;
      case "Enter":
        event.preventDefault();
        activate(activeRow);
        return;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close("escape");
        return;
      case "*":
        event.preventDefault();
        if (activeRow?.kind === "model") toggleFavorite(activeRow.item);
        return;
      case "ArrowRight": {
        const field = event.currentTarget;
        const atEnd =
          field.selectionStart === field.value.length && field.selectionEnd === field.value.length;
        if (
          !event.shiftKey &&
          atEnd &&
          activeRow?.kind === "model" &&
          activeRow.item.efforts.length > 0
        ) {
          event.preventDefault();
          cycleEffort(activeRow.item);
        }
        return;
      }
    }
  }

  useLayoutEffect(() => {
    if (!open) return;
    const update = (event?: Event) => {
      const anchor = triggerRef.current;
      if (anchor === null) return;
      if (event?.target instanceof Node && panel.current?.contains(event.target) === true) return;
      const rect = anchor.getBoundingClientRect();
      const next = panelPosition(
        rect,
        { width: window.innerWidth, height: window.innerHeight },
        placement,
      );
      setPosition((previous) => (samePosition(previous, next) ? previous : next));
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, placement]);

  useEffect(() => {
    if (!open) return;
    input.current?.focus({ preventScroll: true });
    const away = (event: MouseEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target) !== true) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
  }, [open, activeKey, rows]);

  const modifier = platformModifier() === "Meta" ? "Cmd" : "Ctrl";
  const hasEfforts = activeRow?.kind === "model" && activeRow.item.efforts.length > 0;
  const hint = `Up and Down move, Enter chooses, ${modifier}+D stars${
    hasEfforts ? ", Right arrow changes effort" : ""
  }`;
  const matchCount = rows.filter((row) => row.kind === "model").length;
  const nothingListed = models.length === 0 && offTools.length === 0 && checkingTools.length === 0;
  const empty =
    nothingListed && !allowCustom
      ? emptyText
      : query.trim() !== "" && nav.length === 0
        ? `No model matches “${query.trim()}”.`
        : null;

  return (
    <div className={["model-picker", className].filter(Boolean).join(" ")} ref={root}>
      {trigger({
        ref: triggerRef,
        onClick: () => (open ? close("toggle") : show()),
        onKeyDown: (event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            show();
          }
        },
        "aria-haspopup": "dialog",
        "aria-expanded": open,
        "aria-controls": open ? panelId : undefined,
        disabled,
      })}
      {open && (
        <div
          ref={panel}
          id={panelId}
          className="model-picker__panel"
          role="dialog"
          aria-label="Choose a model"
          data-side={position?.side}
          style={
            position === null
              ? { visibility: "hidden" }
              : {
                  left: position.left,
                  width: position.width,
                  top: position.top,
                  bottom: position.bottom,
                  maxHeight: position.maxHeight,
                }
          }
          onMouseDown={(event) => {
            if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
          }}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (next instanceof Node && root.current?.contains(next) !== true) setOpen(false);
          }}
        >
          <div className="model-picker__search">
            <Icon name="search" />
            <input
              ref={input}
              className="model-picker__input"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={listId}
              aria-activedescendant={activeRow === undefined ? undefined : optionId(activeRow)}
              aria-describedby={hintId}
              aria-label="Search models"
              aria-keyshortcuts={`${platformModifier()}+D`}
              placeholder="Search models"
              spellCheck={false}
              autoComplete="off"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveKey(null);
              }}
              onKeyDown={onInputKeyDown}
            />
          </div>
          <div
            id={listId}
            ref={list}
            className="model-picker__list"
            role="listbox"
            aria-label="Models"
          >
            {rows.map((row) => {
              if (row.kind === "heading") return <HeadingRow key={row.key} row={row} />;
              if (row.kind === "note") return <NoteRow key={row.key} text={row.text} />;
              const id = optionId(row);
              const active = activeRow?.key === row.key;
              const hover = () => setActiveKey(row.key);
              if (row.kind === "toggle") {
                return (
                  <ToggleRow
                    key={row.key}
                    row={row}
                    id={id}
                    active={active}
                    onHover={hover}
                    onActivate={() => activate(row)}
                  />
                );
              }
              if (row.kind === "custom") {
                return (
                  <CustomRow
                    key={row.key}
                    model={row.model}
                    id={id}
                    active={active}
                    onHover={hover}
                    onActivate={() => activate(row)}
                  />
                );
              }
              if (row.kind === "off") {
                return (
                  <OffToolRow
                    key={row.key}
                    row={row}
                    id={id}
                    active={active}
                    canTurnOn={turnOn !== null}
                    busy={turningOn.has(row.profile.id)}
                    onHover={hover}
                    onActivate={() => activate(row)}
                  />
                );
              }
              return (
                <ModelRow
                  key={row.key}
                  row={row}
                  id={id}
                  active={active}
                  current={isCurrent(row.item)}
                  effort={effortFor(row.item)}
                  onHover={hover}
                  onChoose={choose}
                  onToggleFavorite={toggleFavorite}
                />
              );
            })}
          </div>
          {empty !== null && <p className="model-picker__empty">{empty}</p>}
          {turnOnError !== null && (
            <p className="model-picker__error" role="alert">
              {turnOnError}
            </p>
          )}
          <p className="model-picker__hint" id={hintId}>
            {hint}
          </p>
          <span className="sr-only" role="status">
            {query.trim() === "" ? "" : `${matchCount} ${matchCount === 1 ? "match" : "matches"}`}
          </span>
        </div>
      )}
    </div>
  );
}
