import { useEffect, useMemo, useRef, useState } from "react";

import { useShell } from "@/features/sync/useShell";

import { Orb } from "./Orb";
import { OrbPanel } from "./OrbPanel";
import { needsYouItems, workingCount } from "./orbModel";
import { groupTimers, nextScheduled } from "./timersModel";
import { useNow } from "./useNow";
import { useTimers } from "./useTimers";
import "./TimersShared.css";
import "./Orb.css";

/**
 * `/widget`: the floating orb's own page. The orb is a small round button; opened, it becomes the
 * compact panel. It draws no app frame, so the window can be just the orb.
 */
export function WidgetPage() {
  const api = useTimers();
  const { data: shell } = useShell();
  const [open, setOpen] = useState(false);
  const orb = useRef<HTMLButtonElement>(null);
  const closer = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const upcoming = useMemo(() => groupTimers(api.timers ?? []).upcoming, [api.timers]);
  const next = useMemo(() => nextScheduled(api.timers ?? []), [api.timers]);
  const needs = useMemo(() => needsYouItems(shell), [shell]);
  const working = workingCount(shell);
  const now = useNow(1_000, upcoming.length > 0);

  useEffect(() => {
    const previous = document.title;
    document.title = "Orb — Uriel";
    return () => {
      document.title = previous;
    };
  }, []);

  // Move focus with the swap: into the panel when it opens, back to the orb when it closes.
  useEffect(() => {
    if (open) {
      opened.current = true;
      closer.current?.focus();
    } else if (opened.current) {
      orb.current?.focus();
    }
  }, [open]);

  return (
    <main
      className="tm-root orb-page"
      aria-label="Uriel orb"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) setOpen(false);
      }}
    >
      {open ? (
        <OrbPanel
          api={api}
          upcoming={upcoming}
          now={now}
          needs={needs}
          working={working}
          providers={shell?.providers ?? []}
          onClose={() => setOpen(false)}
          closeRef={closer}
        />
      ) : (
        <Orb
          next={next}
          now={now}
          needs={needs.length}
          working={working}
          onOpen={() => setOpen(true)}
          buttonRef={orb}
        />
      )}
    </main>
  );
}
