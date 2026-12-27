import type { Attachment } from "@chorus/core";
import { useSyncExternalStore } from "react";

export interface DraftAttachment {
  attachment: Attachment;
  previewUrl?: string;
}

/** The files of an unsent message, and how many are still on their way to the server. */
export interface DraftFiles {
  attachments: readonly DraftAttachment[];
  uploading: number;
}

/** Session storage, not local storage: a draft may be private and should end with the tab. */
const TEXT_KEY = "chorus.draft.";
const NO_FILES: DraftFiles = { attachments: [], uploading: 0 };

/** Texts the browser refused to store; they last until the page is closed or loaded again. */
const unstored = new Map<string, string>();
const files = new Map<string, DraftFiles>();
const listeners = new Set<() => void>();

function publish() {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What was typed for a thread and not sent yet. */
export function readDraftText(threadId: string): string {
  const kept = unstored.get(threadId);
  if (kept !== undefined) return kept;
  try {
    return sessionStorage.getItem(TEXT_KEY + threadId) ?? "";
  } catch {
    return "";
  }
}

export function writeDraftText(threadId: string, text: string): void {
  unstored.delete(threadId);
  try {
    if (text === "") sessionStorage.removeItem(TEXT_KEY + threadId);
    else sessionStorage.setItem(TEXT_KEY + threadId, text);
  } catch {
    unstored.set(threadId, text);
  }
  publish();
}

export function updateDraftFiles(
  threadId: string,
  change: (current: DraftFiles) => DraftFiles,
): void {
  const next = change(files.get(threadId) ?? NO_FILES);
  if (next.attachments.length === 0 && next.uploading === 0) files.delete(threadId);
  else files.set(threadId, next);
  publish();
}

/** Puts back a message that could not be sent, in front of anything written since. */
export function restoreDraft(
  threadId: string,
  message: { text: string; attachments: readonly DraftAttachment[] },
): void {
  const since = readDraftText(threadId);
  writeDraftText(
    threadId,
    [message.text, since].filter((part) => part.trim() !== "").join("\n\n") || message.text,
  );
  updateDraftFiles(threadId, (current) => ({
    ...current,
    attachments: [...message.attachments, ...current.attachments],
  }));
}

const WORD = /[\p{L}\p{N}_]/u;

/** Whether two texts next to each other are two texts, and not the halves of one word. */
function isSeam(before: string, after: string): boolean {
  return !WORD.test(before.slice(-1)) || !WORD.test(after.slice(0, 1));
}

/**
 * Takes out a text that has gone its own way, and keeps what was written before or after it since.
 * A draft in which that text was changed stays whole: twice is better than lost.
 */
export function removeFromDraft(threadId: string, sent: string): void {
  const draft = readDraftText(threadId);
  const after = draft.slice(sent.length);
  const before = draft.slice(0, -sent.length);
  if (draft.startsWith(sent) && isSeam(sent, after)) writeDraftText(threadId, after.trimStart());
  else if (draft.endsWith(sent) && isSeam(before, sent)) {
    writeDraftText(threadId, before.trimEnd());
  }
}

export function useDraftText(threadId: string): string {
  return useSyncExternalStore(subscribe, () => readDraftText(threadId));
}

export function useDraftFiles(threadId: string): DraftFiles {
  return useSyncExternalStore(subscribe, () => files.get(threadId) ?? NO_FILES);
}
