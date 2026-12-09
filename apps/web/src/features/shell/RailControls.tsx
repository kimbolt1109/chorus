import type { ComponentPropsWithRef } from "react";

import { Link } from "@/features/routing/Link";
import { ariaKeyShortcuts } from "@/lib/keybindings";
import { Kbd } from "@/ui/controls/Kbd";

import { RailIcon, type RailIconName } from "./RailIcon";

/**
 * What the control is called, and its shortcut when it has one. Shown on hover, on focus, and
 * while Ctrl or Cmd is held (ADR 006, amended): an icon has no room for a permanent chip.
 */
function RailTip({ label, shortcut }: { label: string; shortcut?: string | null }) {
  const keys = shortcut !== undefined && shortcut !== null && shortcut !== "" ? shortcut : null;
  return (
    <span className="rail-tip" data-keys={keys !== null || undefined} aria-hidden="true">
      {label}
      {keys !== null && <Kbd keys={keys} />}
    </span>
  );
}

/** A 36 px round icon button (44 target through a 4 px outset), or 28 px with `small`. */
export function RailButton({
  icon,
  label,
  shortcut,
  small,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"button">, "children"> & {
  icon: RailIconName;
  label: string;
  shortcut?: string | null;
  small?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      className={["rail-btn", small && "rail-btn--sm", className].filter(Boolean).join(" ")}
      aria-label={label}
      aria-keyshortcuts={ariaKeyShortcuts(shortcut)}
    >
      <RailIcon name={icon} small={small} />
      <RailTip label={label} shortcut={shortcut} />
    </button>
  );
}

/** The same round icon as a link: the rail's Workflows, Timers, Usage and Settings. */
export function RailLink({
  href,
  icon,
  label,
  shortcut,
  current,
  count,
}: {
  href: string;
  icon: RailIconName;
  label: string;
  shortcut?: string | null;
  current?: boolean;
  count?: number;
}) {
  return (
    <Link
      className="rail-btn"
      href={href}
      aria-label={count !== undefined && count > 0 ? label + ", " + count + " open" : label}
      aria-current={current ? "page" : undefined}
      aria-keyshortcuts={ariaKeyShortcuts(shortcut)}
    >
      <RailIcon name={icon} />
      {count !== undefined && count > 0 && (
        <span className="rail-btn__count" aria-hidden="true">
          {count}
        </span>
      )}
      <RailTip label={label} shortcut={shortcut} />
    </Link>
  );
}
