import { applyAutomationEvent, type AutomationEvent, type AutomationSnapshot } from "@chorus/core";

import type { ScreenHost } from "./types.js";

export interface AutomationStore {
  /** The latest snapshot, or null before the first one arrives. */
  snapshot(): AutomationSnapshot | null;
  /** Subscribes once; safe to call from every screen's enter. */
  ensure(): void;
  stop(): void;
}

/**
 * One subscription to the automation topic, shared by the workflow and schedule screens. Applying
 * an event is idempotent, so a late or duplicated event still converges.
 */
export function createAutomationStore(host: ScreenHost): AutomationStore {
  let snapshot: AutomationSnapshot | null = null;
  let unsubscribe: (() => void) | null = null;

  return {
    snapshot: () => snapshot,
    ensure() {
      if (unsubscribe !== null) return;
      unsubscribe = host.client.subscribe<AutomationSnapshot, AutomationEvent>(
        { kind: "automation" },
        {
          onSnapshot: (next) => {
            snapshot = next;
            host.repaint();
          },
          onEvent: (event) => {
            if (snapshot === null) return;
            snapshot = applyAutomationEvent(snapshot, event);
            host.repaint();
          },
        },
      );
    },
    stop() {
      unsubscribe?.();
      unsubscribe = null;
      snapshot = null;
    },
  };
}
