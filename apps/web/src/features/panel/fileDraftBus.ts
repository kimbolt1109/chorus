import { useSyncExternalStore } from "react";

/**
 * A file that does not exist yet, handed to the right panel's file editor by whatever drafted it
 * (a council's "Save as ADR"). It is never written until the owner saves it in the editor.
 */
export interface FileDraft {
  /** Changes with every draft, so the editor opens a new one even for the same path. */
  id: number;
  projectId: string;
  /** Relative to the project root. */
  path: string;
  text: string;
}

let current: FileDraft | null = null;
let sequence = 0;
const listeners = new Set<() => void>();

function publish() {
  for (const listener of [...listeners]) listener();
}

function subscribeToDraft(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Offers a draft to the panel; a newer draft replaces the one before it. */
export function openFileDraft(draft: Omit<FileDraft, "id">): void {
  sequence += 1;
  current = { ...draft, id: sequence };
  publish();
}

/** Withdraws the draft, when the screen that drafted it goes away. */
export function closeFileDraft(): void {
  if (current === null) return;
  current = null;
  publish();
}

export function useFileDraft(): FileDraft | null {
  return useSyncExternalStore(subscribeToDraft, () => current);
}
