import { useSyncExternalStore } from "react";

/**
 * A review item a right-panel tab hands to the active thread's composer. It is never
 * written to the workspace: the user sends it as text, or removes it.
 */
export type ComposerReference =
  | {
      id: string;
      kind: "diff_comment";
      file: string;
      line: number;
      side: "old" | "new";
      snippet: string;
      comment: string;
    }
  | {
      id: string;
      kind: "file_comment";
      file: string;
      line: number;
      snippet: string;
      comment: string;
    }
  | {
      id: string;
      kind: "preview_annotation";
      url: string;
      viewport: string;
      selector?: string;
      note: string;
    };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A reference as a caller builds it; the bus owns the id. */
export type ComposerReferenceInput = DistributiveOmit<ComposerReference, "id">;

const NO_REFERENCES: readonly ComposerReference[] = [];
const references = new Map<string, ComposerReference[]>();
const listeners = new Set<() => void>();
let sequence = 0;

function publish() {
  for (const listener of [...listeners]) listener();
}

function subscribeToReferences(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Attaches a review item to a thread's next message. */
export function addComposerReference(threadId: string, ref: ComposerReferenceInput): void {
  sequence += 1;
  const current = references.get(threadId) ?? [];
  references.set(threadId, [...current, { ...ref, id: "reference-" + sequence }]);
  publish();
}

/** Removes one chip, leaving the others in place. */
export function removeComposerReference(threadId: string, id: string): void {
  const current = references.get(threadId);
  if (current === undefined) return;
  const next = current.filter((reference) => reference.id !== id);
  if (next.length === current.length) return;
  if (next.length === 0) references.delete(threadId);
  else references.set(threadId, next);
  publish();
}

/** Removes the chips that went out with a message; one added since belongs to the next. */
export function removeSentReferences(threadId: string, sent: readonly ComposerReference[]): void {
  for (const { id } of sent) removeComposerReference(threadId, id);
}

/** A short chip label: the anchored location, never the note text. */
export function referenceLabel(ref: ComposerReference): string {
  switch (ref.kind) {
    case "diff_comment":
    case "file_comment":
      return `${ref.file}:${ref.line}`;
    case "preview_annotation":
      return ref.selector ? `${ref.url} ${ref.selector}` : ref.url;
  }
}

function quoteLines(lines: readonly string[]): string[] {
  return lines.map((line) => (line.trim() === "" ? ">" : `> ${line}`));
}

/** One reference as a deterministic Markdown block: same input, same message text. */
export function formatReference(ref: ComposerReference): string {
  switch (ref.kind) {
    case "diff_comment": {
      const lines = [`> Review comment on \`${ref.file}:${ref.line}\` (${ref.side} side):`];
      const snippet = ref.snippet.trim();
      if (snippet !== "") {
        lines.push(">", ...quoteLines(["```diff", ...snippet.split("\n"), "```"]));
      }
      lines.push(">", ...quoteLines(ref.comment.trim().split("\n")));
      return lines.join("\n");
    }
    case "file_comment": {
      const lines = [`> Review comment on \`${ref.file}:${ref.line}\`:`];
      const snippet = ref.snippet.trim();
      if (snippet !== "") lines.push(">", ...quoteLines(snippet.split("\n")));
      lines.push(">", ...quoteLines(ref.comment.trim().split("\n")));
      return lines.join("\n");
    }
    case "preview_annotation": {
      const selector = ref.selector?.trim() ? ` at \`${ref.selector.trim()}\`` : "";
      const lines = [`> Preview annotation on \`${ref.url}\` (${ref.viewport})${selector}:`];
      lines.push(">", ...quoteLines(ref.note.trim().split("\n")));
      return lines.join("\n");
    }
  }
}

/** The message actually sent: reference blocks first, then whatever the user typed. */
export function formatReferencesForMessage(
  refs: readonly ComposerReference[],
  userText: string,
): string {
  if (refs.length === 0) return userText;
  const block = refs.map(formatReference).join("\n\n");
  return userText.trim() === "" ? block : block + "\n\n" + userText;
}

/** Live references attached to one thread's composer. */
export function useComposerReferences(threadId: string): readonly ComposerReference[] {
  return useSyncExternalStore(
    subscribeToReferences,
    () => references.get(threadId) ?? NO_REFERENCES,
  );
}
