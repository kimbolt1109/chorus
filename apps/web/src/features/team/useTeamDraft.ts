import { removeFromDraft, useDraftText, writeDraftText } from "@/features/thread/threadDrafts";

/**
 * What the owner is writing to a run's agents. It outlives its box: when the run reaches a gate,
 * the box makes way for the feedback field, which goes on with the same text, and back again.
 */
export function useTeamDraft(runId: string) {
  const textKey = "team:" + runId;
  const recipientKey = "team-recipient:" + runId;
  return {
    text: useDraftText(textKey),
    setText: (text: string) => writeDraftText(textKey, text),
    /** Takes out what has been sent, and keeps what was written since. */
    removeSent: (text: string) => removeFromDraft(textKey, text),
    recipient: useDraftText(recipientKey) || "all",
    setRecipient: (recipient: string) => writeDraftText(recipientKey, recipient),
  };
}

/** For a field's `ref`: the owner writes on behind its text, unless they are busy elsewhere. */
export function continueWriting(field: HTMLTextAreaElement | null): void {
  if (field === null || (document.activeElement ?? document.body) !== document.body) return;
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}
