import type { Run, TurnInput, TurnItem } from "@chorus/core";

import type { MessageOrigin } from "./threadPorts.js";

export type UserMessage = Extract<TurnItem, { type: "user_message" }>;

/**
 * A turn that can take more messages keeps the one that began it as its first item. Clients from
 * before messages were kept this way show a turn's stored messages in place of its input, and would
 * lose the first one otherwise. The ID is the one clients give the input when they show it.
 */
export function firstMessageOf(runId: string, input: TurnInput): UserMessage {
  return userMessage(`${runId}:input`, input);
}

export function userMessage(
  id: string,
  { text, attachments }: TurnInput,
  from?: MessageOrigin,
): UserMessage {
  return {
    id,
    type: "user_message",
    status: "completed",
    text,
    attachments,
    ...originMarks(from),
  };
}

/** Each is left out where it does not apply, as for a message that the owner did not write. */
export function originMarks(from: MessageOrigin | undefined): MessageOrigin {
  return {
    ...(from?.fromOwner === true ? { fromOwner: true } : {}),
    ...(from?.clientMessageId === undefined ? {} : { clientMessageId: from.clientMessageId }),
  };
}

/** Whether an item only repeats what the run was asked, as Codex does too. */
export function repeatsInput({ id, input }: Run, item: UserMessage): boolean {
  return item.id === `${id}:input` || item.text.trim() === input.text.trim();
}
