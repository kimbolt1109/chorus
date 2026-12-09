import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { RailIcon } from "@/features/shell/RailIcon";

export interface PickerOption {
  id: string;
  title: string;
  /** The line under the title: what the choice is, or why it cannot be chosen. */
  sub?: string;
  mark?: ReactNode;
  /** Shown, with its reason in `sub`, but not chosen. */
  disabled?: boolean;
}

/**
 * A picker pill in the composer row (LEDGER: 32 high, hairline) that opens a list of choices.
 * The list takes focus; arrows move, Enter chooses, Escape and a click outside close it.
 */
export function TodayPicker({
  label,
  valueName,
  selectedId,
  options,
  emptyText = "Nothing to choose from.",
  onSelect,
  children,
}: {
  /** What is being picked: "Mode", "Model", "Group", "Project". */
  label: string;
  /** The current choice, spoken as "Mode: Solo". */
  valueName: string;
  selectedId: string | null;
  options: readonly PickerOption[];
  emptyText?: string;
  onSelect(id: string): void;
  /** What the pill shows. */
  children: ReactNode;
}) {
  const listId = useId();
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (!open) return;
    list.current?.focus();
    const away = (event: MouseEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target) !== true) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  function show() {
    const current = options.findIndex((option) => option.id === selectedId);
    setActive(Math.max(0, current));
    setOpen(true);
  }

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) trigger.current?.focus();
  }

  function choose(option: PickerOption | undefined) {
    if (option === undefined || option.disabled === true) return;
    onSelect(option.id);
    close(true);
  }

  function onListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = options.length - 1;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((index) => Math.min(last, index + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive((index) => Math.max(0, index - 1));
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(last);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        choose(options[active]);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
    }
  }

  return (
    <span className="today-picker" ref={root}>
      <button
        ref={trigger}
        className="today-pill"
        type="button"
        aria-label={`${label}: ${valueName}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            show();
          }
        }}
      >
        {children}
        <RailIcon name="chevron" small />
      </button>
      {open && (
        <div
          ref={list}
          id={listId}
          className="today-menu"
          role="listbox"
          aria-label={label}
          tabIndex={-1}
          aria-activedescendant={`${listId}-${active}`}
          onKeyDown={onListKeyDown}
        >
          {options.length === 0 && <div className="today-menu__empty">{emptyText}</div>}
          {options.map((option, index) => (
            <div
              key={option.id}
              id={`${listId}-${index}`}
              className="today-menu__option"
              role="option"
              aria-selected={option.id === selectedId}
              aria-disabled={option.disabled === true ? true : undefined}
              data-active={index === active || undefined}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(option)}
            >
              {option.mark}
              <span className="today-menu__text">
                <span className="today-menu__title">{option.title}</span>
                {option.sub !== undefined && <span className="today-menu__sub">{option.sub}</span>}
              </span>
            </div>
          ))}
        </div>
      )}
    </span>
  );
}
