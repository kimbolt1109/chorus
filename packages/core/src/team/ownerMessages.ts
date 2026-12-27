import { insertBeforeBlockFormat, safeUserText } from "./promptBlocks.js";
import type { TeamMessage } from "./teamModel.js";

/** All that one prompt quotes of what the owner said; the newest messages come first in line. */
const MAX_QUOTED_CHARS = 6_000;

/** An agent about to be spoken to. */
export interface OwnerMessageReader {
  threadId: string;
  taskId: string | null;
}

/** The agent a message was addressed to. */
export interface OwnerMessageTarget {
  taskId: string | null;
  label: string;
}

export interface UnreadOwnerMessages {
  text: string;
  /** Ids of the messages quoted in `text`. */
  quoted: string[];
}

/** Whether a message is the owner's word to the agents, which each of them has to be given. */
export function isOwnerInstruction(message: TeamMessage): boolean {
  return message.deliveredTo !== undefined;
}

/**
 * What the owner told this agent since it was last given anything. A message for one agent is for
 * everyone who works on that agent's task: whoever takes the work over or judges it needs it too.
 * Null when there is nothing new.
 */
export function unreadOwnerMessages(
  messages: readonly TeamMessage[],
  reader: OwnerMessageReader,
  targetOf: (threadId: string) => OwnerMessageTarget | null,
): UnreadOwnerMessages | null {
  const given = messages.findLastIndex(
    ({ deliveredTo }) => deliveredTo?.includes(reader.threadId) === true,
  );
  const unread = messages.slice(given + 1).flatMap((message) => {
    if (!isOwnerInstruction(message)) return [];
    if (message.to === "all") return [{ message, to: "everyone" }];
    if (message.to === reader.threadId) return [{ message, to: "you" }];
    const target = targetOf(message.to);
    const isSameTask = reader.taskId !== null && target?.taskId === reader.taskId;
    return isSameTask ? [{ message, to: `"${target.label}", on this task` }] : [];
  });
  if (unread.length === 0) return null;

  const lines: string[] = [];
  const quoted: string[] = [];
  let left = MAX_QUOTED_CHARS;
  for (const { message, to } of unread.toReversed()) {
    const text = message.text.trim();
    if (text.length > left && quoted.length > 0) break;
    const shown =
      text.length <= left
        ? text
        : `${text.slice(0, left)}\n(${text.length - left} more characters left out)`;
    lines.unshift(`To ${to}:\n${safeUserText(shown)}`);
    quoted.push(message.id);
    left -= Math.min(text.length, left);
  }
  const leftOut = unread.length - quoted.length;
  if (leftOut > 0) lines.unshift(`(${leftOut} earlier left out)`);
  return { text: lines.join("\n\n"), quoted: quoted.reverse() };
}

const WINS =
  "Where it disagrees with the plan, a brief or the acceptance criteria, the owner's word wins; a later message wins over an earlier one.";

/** The prompt with the owner's messages in it, ahead of the reply format it ends with. */
export function withOwnerMessages(prompt: string, unread: UnreadOwnerMessages): string {
  return insertBeforeBlockFormat(
    prompt,
    `From the owner of this project, said since the work began. ${WINS}\n\n${unread.text}`,
  );
}

/** What an agent is sent in the middle of its turn. */
export function ownerInterjection(unread: UnreadOwnerMessages): string {
  return `The owner of this project says this while you work. Take it into account and go on with your task. ${WINS}\n\n${unread.text}`;
}
