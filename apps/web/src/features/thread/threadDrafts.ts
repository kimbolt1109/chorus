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
/** The id and the content of a message that was put back, for as long as nobody changes it. */
const RETURNED_KEY = "chorus.returned.";
const NO_FILES: DraftFiles = { attachments: [], uploading: 0 };

/** What the browser refused to store; it lasts until the page is closed or loaded again. */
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

function recall(key: string): string {
  const kept = unstored.get(key);
  if (kept !== undefined) return kept;
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function keep(key: string, value: string) {
  unstored.delete(key);
  try {
    if (value === "") sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    unstored.set(key, value);
  }
}

/** What was typed for a thread and not sent yet. */
export function readDraftText(threadId: string): string {
  return recall(TEXT_KEY + threadId);
}

export function writeDraftText(threadId: string, text: string): void {
  keep(TEXT_KEY + threadId, text);
  keep(RETURNED_KEY + threadId, "");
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

/** Random, and made without `crypto.randomUUID`, which a phone on the plain-http link has not. */
function newMessageId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function returnedAs(id: string, body: string, attachments: readonly DraftAttachment[]): string {
  return [id, body, ...attachments.map(({ attachment }) => attachment.id)].join(" ");
}

/**
 * The id a message goes to the server under. One that was put back and not changed since keeps the
 * id it had: the server may have it already, and must not run it twice.
 */
export function messageIdFor(
  threadId: string,
  body: string,
  attachments: readonly DraftAttachment[],
): string {
  const returned = recall(RETURNED_KEY + threadId);
  const id = returned.slice(0, returned.indexOf(" "));
  return id !== "" && returned === returnedAs(id, body, attachments) ? id : newMessageId();
}

/** A message on its way: what was in the box, and what the server was given of it. */
export interface OutgoingMessage {
  text: string;
  attachments: readonly DraftAttachment[];
  id: string;
  body: string;
}

/** Puts back a message that could not be sent, in front of anything written since. */
export function restoreDraft(threadId: string, message: OutgoingMessage): void {
  const since = readDraftText(threadId);
  writeDraftText(
    threadId,
    [message.text, since].filter((part) => part.trim() !== "").join("\n\n") || message.text,
  );
  updateDraftFiles(threadId, (current) => ({
    ...current,
    attachments: [...message.attachments, ...current.attachments],
  }));
  keep(RETURNED_KEY + threadId, returnedAs(message.id, message.body, message.attachments));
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
