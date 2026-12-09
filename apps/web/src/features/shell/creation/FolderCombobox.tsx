import { Fragment, useId, useState, type KeyboardEvent, type Ref } from "react";

import { Badge } from "@/ui/display/Badge";
import { Icon } from "@/ui/icons/Icon";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";

import { commonStart, separatorOf } from "./folderPickerModel";
import { useFolderSuggestions, type FolderSuggestion } from "./useFolderSuggestions";

import "./FolderPicker.css";

const NO_SUGGESTIONS: FolderSuggestion[] = [];

/**
 * One box for a folder: a path completes its subfolders (Tab takes the shared start), a word
 * searches this computer, and empty shows the places to start from.
 */
export function FolderCombobox({
  value,
  onChange,
  onBrowse,
  error,
  inputRef,
}: {
  value: string;
  onChange(value: string): void;
  onBrowse(): void;
  error?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [nav, setNav] = useState<{ items: FolderSuggestion[]; index: number } | null>(null);
  const suggestions = useFolderSuggestions(value, open);
  const items = open ? suggestions.items : NO_SUGGESTIONS;

  // A search lands on its best hit so Enter takes it; other lists wait for an arrow key.
  const index =
    nav !== null && nav.items === items
      ? nav.index
      : suggestions.mode === "search" && items.length > 0
        ? 0
        : -1;
  const move = (next: number): void => setNav({ items, index: next });

  const showStatus =
    open &&
    (suggestions.loading ||
      suggestions.message !== null ||
      suggestions.note !== null ||
      items.length === 0);
  const showWell = open && (items.length > 0 || showStatus);

  function pick(item: FolderSuggestion): void {
    if (suggestions.mode === "search") {
      onChange(item.path);
      setOpen(false);
      return;
    }
    // A place or a completion opens up: the box keeps its subfolders in view.
    onChange(item.path + separatorOf(item.path));
    setNav(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) setOpen(true);
      else if (items.length > 0) move(Math.min(index + 1, items.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (open && items.length > 0) move(Math.max(index - 1, -1));
    } else if (event.key === "Enter") {
      const item = open ? items[index] : undefined;
      if (item !== undefined) {
        event.preventDefault();
        pick(item);
      }
    } else if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        setOpen(false);
      }
    } else if (event.key === "Tab" && !event.shiftKey && open) {
      const chosen = items[index];
      if (chosen !== undefined) {
        event.preventDefault();
        pick(chosen);
      } else if (suggestions.mode === "complete" && !suggestions.loading) {
        const names = items.map((item) => item.name);
        const added = commonStart(suggestions.prefix, names);
        if (added !== null) {
          event.preventDefault();
          const sep = /[\\/]/.test(suggestions.dir)
            ? separatorOf(suggestions.dir)
            : separatorOf(items[0]?.path ?? "");
          onChange(suggestions.dir + added + (names.length === 1 ? sep : ""));
        }
      }
    }
  }

  const activeId =
    open && index >= 0 && items[index] !== undefined ? `${listId}-${index}` : undefined;

  return (
    <div
      className="folder-field"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Input
        ref={inputRef}
        label="Project folder"
        help="Type a path, or a folder name to search for it."
        error={error}
        mono
        required
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-expanded={showWell}
        aria-controls={showWell && items.length > 0 ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        value={value}
        hint={
          <IconButton
            className="folder-field__browse"
            icon="folder"
            label="Browse folders"
            onClick={onBrowse}
          />
        }
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setOpen(true);
          onChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      {showWell && (
        <div className="folder-popover">
          {items.length > 0 && (
            <div id={listId} className="folder-list" role="listbox" aria-label="Folders">
              {items.map((item, position) => (
                <Fragment key={item.key}>
                  {item.group !== null && item.group !== items[position - 1]?.group && (
                    <div className="folder-list__group" aria-hidden="true">
                      {item.group}
                    </div>
                  )}
                  <div
                    id={`${listId}-${position}`}
                    role="option"
                    aria-selected={position === index}
                    className="folder-option"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pick(item)}
                  >
                    <Icon name="folder" className="folder-option__icon" />
                    <span className="folder-option__text">
                      <span className="folder-option__name truncate">{item.name}</span>
                      {item.parent !== null && (
                        <span className="folder-option__sub truncate">{item.parent}</span>
                      )}
                    </span>
                    {item.isGitRepo && <Badge variant="outline">Git</Badge>}
                    {item.isProject && <Badge variant="accent">Already added</Badge>}
                  </div>
                </Fragment>
              ))}
            </div>
          )}
          {showStatus && (
            <div
              className={
                suggestions.message === null ? "folder-status" : "folder-status folder-status--bad"
              }
              role="status"
            >
              {statusText(suggestions, items.length)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function statusText(
  suggestions: { loading: boolean; message: string | null; note: string | null; mode: string },
  count: number,
): string {
  if (suggestions.message !== null) return suggestions.message;
  if (suggestions.loading) return suggestions.mode === "search" ? "Searching…" : "Looking…";
  if (suggestions.note !== null) return suggestions.note;
  if (count === 0)
    return suggestions.mode === "search" ? "No folder matches that." : "No matching folders.";
  return "";
}
