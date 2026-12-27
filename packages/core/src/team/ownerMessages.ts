import { evenShare, startOfText } from "./evenShare.js";
import { insertBeforeBlockFormat, safeUserText } from "./promptBlocks.js";
import type { TeamMessage } from "./teamModel.js";

/** All that one prompt quotes of what the owner said; when that is too little, long messages are cut. */
const MAX_QUOTED_CHARS = 6_000;
/** With more than the newest of these, each would get too little of that room to make sense. */
const MAX_QUOTED_MESSAGES = 20;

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
 * What the owner told this agent and it has not been given yet. A message for one agent is for
 * everyone who works on that agent's task: whoever takes the work over or judges it needs it too.
 * Null when there is nothing new.
 */
export function unreadOwnerMessages(
  messages: readonly TeamMessage[],
  reader: OwnerMessageReader,
  targetOf: (threadId: string) => OwnerMessageTarget | null,
): UnreadOwnerMessages | null {
  const forReader = messages.flatMap((message) => {
    if (!isOwnerInstruction(message)) return [];
    const isGiven = message.deliveredTo?.includes(reader.threadId) === true;
    if (message.to === "all") return [{ message, isGiven, to: "everyone" }];
    if (message.to === reader.threadId) return [{ message, isGiven, to: "you" }];
    const target = targetOf(message.to);
    const isSameTask = reader.taskId !== null && target?.taskId === reader.taskId;
    return isSameTask ? [{ message, isGiven, to: `"${target.label}", on this task` }] : [];
  });
  // Only ever the newest: what was left out once must not come up later as if it were new.
  const unread = forReader.slice(-MAX_QUOTED_MESSAGES).filter(({ isGiven }) => !isGiven);
  if (unread.length === 0) return null;

  const texts = unread.map(({ message }) => message.text.trim());
  const sizes = texts.map(({ length }) => length);
  const share = evenShare(sizes, MAX_QUOTED_CHARS);
  const lines = unread.map(
    ({ to }, at) => `To ${to}:\n${safeUserText(startOfText(texts[at]!, share))}`,
  );
  const lastGiven = forReader.findLastIndex(({ isGiven }) => isGiven);
  const leftOut = forReader.slice(lastGiven + 1, -MAX_QUOTED_MESSAGES).length;
  if (leftOut > 0) lines.unshift(`(${leftOut} earlier left out)`);
  return { text: lines.join("\n\n"), quoted: unread.map(({ message }) => message.id) };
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
