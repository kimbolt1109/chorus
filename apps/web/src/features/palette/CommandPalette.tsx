import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { useModelUse } from "@/features/models/useModelUse";
import { platformModifier } from "@/lib/keyboard";
import { Kbd } from "@/ui/controls/Kbd";
import { ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";

import {
  capModelRows,
  filterResults,
  paletteResults,
  type ModelSwitchHandler,
  type PaletteAction,
  type PaletteResult,
} from "./paletteResults";
import "./Palette.css";

const scopes = ["All", "Threads", "Actions", "Models"] as const;
type Scope = (typeof scopes)[number];
const groups = ["Threads", "Actions", "Models"] as const;

function Marked({ text, positions }: { text: string; positions: number[] }) {
  const matches = new Set(positions);
  const spans: { text: string; marked: boolean }[] = [];
  for (let index = 0; index < text.length; index++) {
    const marked = matches.has(index);
    const current = spans.at(-1);
    if (current?.marked === marked) current.text += text.charAt(index);
    else spans.push({ text: text.charAt(index), marked });
  }
  return spans.map((span, index) =>
    span.marked ? <mark key={index}>{span.text}</mark> : span.text,
  );
}

export function CommandPalette({
  shell,
  actions,
  onSelectModel,
  close,
}: {
  shell: ShellSnapshot | null;
  actions: PaletteAction[];
  onSelectModel?: ModelSwitchHandler;
  close(): void;
}) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("All");
  const [active, setActive] = useState(0);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const terms = query.trim().split(/\s+/).filter(Boolean);
  const modelUse = useModelUse();
  const selectModel: ModelSwitchHandler | undefined =
    onSelectModel === undefined
      ? undefined
      : (profileId, model) => {
          onSelectModel(profileId, model);
          modelUse.recordUse({ profileId, model: model.model });
        };
  const results = filterResults(
    paletteResults(shell, actions, selectModel, {
      favorites: modelUse.favorites,
      recents: modelUse.recents,
      nowMs: Date.now(),
    }),
    terms,
  );
  const grouped = groups.map((group) => ({
    group,
    items: results.filter((result) => result.group === group),
  }));
  const modelItems = grouped.find(({ group }) => group === "Models")?.items ?? [];
  const modelRows = capModelRows(modelItems);
  const visible = grouped
    .filter(({ group }) => scope === "All" || scope === group)
    .map((entry) => (entry.group === "Models" ? { ...entry, items: modelRows.shown } : entry));
  const ordered = visible.flatMap(({ items }) => items);
  const hiddenModels = visible.some(({ group }) => group === "Models") ? modelRows.hidden : 0;
  const selectedIndex = Math.min(active, ordered.length - 1);
  const selected = ordered[selectedIndex];
  const optionId = (index: number) => id + "-option-" + index;

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected?.id]);

  function select(result: PaletteResult) {
    close();
    result.run();
  }

  function changeScope(next: Scope) {
    setScope(next);
    setActive(0);
    input.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.altKey) return;
    const modPressed = platformModifier() === "Meta" ? event.metaKey : event.ctrlKey;
    if (modPressed && !event.shiftKey && ["1", "2", "3"].includes(event.key)) {
      const target = modelItems[Number(event.key) - 1];
      if (target) {
        event.preventDefault();
        select(target);
      }
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (event.key === "Tab") {
      event.preventDefault();
      const delta = event.shiftKey ? scopes.length - 1 : 1;
      const next = scopes[(scopes.indexOf(scope) + delta) % scopes.length];
      if (next) changeScope(next);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (ordered.length > 0) {
        const direction = event.key === "ArrowDown" ? 1 : -1;
        setActive((selectedIndex + direction + ordered.length) % ordered.length);
      }
    } else if (event.key === "Enter" && selected) {
      event.preventDefault();
      select(selected);
    }
  }

  return (
    <Dialog title="Command palette" hideHeading className="palette" onDismiss={close}>
      <div className="palette__input">
        <Icon name="search" size="lg" />
        <input
          ref={input}
          className="palette__field"
          role="combobox"
          aria-expanded="true"
          aria-label="Search threads, actions, and models"
          aria-autocomplete="list"
          aria-controls={id}
          aria-activedescendant={selected ? optionId(selectedIndex) : undefined}
          placeholder="Search threads, actions, and models"
          value={query}
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <Kbd keys="Esc" />
      </div>
      <div className="palette__scopes">
        <div className="seg" role="group" aria-label="Search scope">
          {scopes.map((item) => (
            <button
              key={item}
              type="button"
              tabIndex={-1}
              aria-pressed={scope === item}
              onClick={() => changeScope(item)}
            >
              {item}
              <span className="tab__count">
                {item === "All"
                  ? results.length
                  : grouped.find(({ group }) => group === item)?.items.length}
              </span>
            </button>
          ))}
        </div>
        <span className="sr-only" role="status">
          {scope}, {ordered.length} results
          {hiddenModels > 0 && `, ${hiddenModels} more models not shown`}
        </span>
      </div>
      <div id={id} className="palette__list" role="listbox" aria-label="Results">
        {visible
          .filter(({ items }) => items.length > 0)
          .map(({ group, items }) => (
            <div role="group" aria-label={group} key={group}>
              <div className="palette__group" aria-hidden="true">
                {group}
              </div>
              {items.map((result, groupIndex) => {
                const index = ordered.indexOf(result);
                const isSelected = index === selectedIndex;
                const modelShortcut =
                  group === "Models" && groupIndex < 3 ? `Mod+${groupIndex + 1}` : undefined;
                const shortcut = result.shortcut ?? modelShortcut;
                return (
                  <div
                    key={result.id}
                    ref={isSelected ? selectedRef : undefined}
                    role="option"
                    id={optionId(index)}
                    aria-selected={isSelected}
                    className="palette__item"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => select(result)}
                  >
                    {result.provider ? (
                      <ProviderBadge {...result.provider} markOnly />
                    ) : (
                      <Icon name={result.icon} />
                    )}
                    <span className="palette__title truncate">
                      <Marked text={result.title} positions={result.titleMatches} />
                    </span>
                    {result.meta && (
                      <span className="palette__meta truncate">
                        <Marked text={result.meta} positions={result.metaMatches} />
                      </span>
                    )}
                    {(shortcut || isSelected) && <Kbd keys={shortcut ?? "Enter"} />}
                  </div>
                );
              })}
              {group === "Models" && hiddenModels > 0 && (
                <div className="palette__more">{hiddenModels} more, keep typing</div>
              )}
            </div>
          ))}
      </div>
      {ordered.length === 0 && (
        <p className="palette__empty">
          {scope === "Models" && !onSelectModel
            ? "Open a thread to switch models"
            : "No matching results"}
        </p>
      )}
      <footer className="palette__foot" aria-hidden="true">
        <span>
          <Kbd keys="↑+↓" /> move
        </span>
        <span>
          <Kbd keys="Enter" /> run
        </span>
        <span>
          <Kbd keys="Tab" /> next scope
        </span>
        <span className="palette__toggle">
          <Kbd keys="Mod+K" /> toggle
        </span>
      </footer>
    </Dialog>
  );
}
