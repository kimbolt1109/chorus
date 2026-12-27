import { evenShare, isOwnerInstruction, startOfText, type TeamMessage } from "@chorus/core";

/** The most one look at the inbox can take of an agent's context. */
export const INBOX_CHARS = 6_000;
export const DEFAULT_INBOX_LIMIT = 20;
export const MAX_INBOX_LIMIT = 50;

/** What startOfText adds to a text it cuts. */
const CUT_NOTE_CHARS = 40;

export interface InboxReader {
  threadId: string;
  taskId: string | null;
}

export interface InboxView {
  text: string;
  /** Ids of the owner's messages the reader now has in full. */
  givenByOwner: string[];
}

export interface InboxInput {
  messages: readonly TeamMessage[];
  reader: InboxReader;
  /** Ids the reader was shown before; null to show those too, with what it sent itself. */
  seen: ReadonlySet<string> | null;
  limit: number;
  now: string;
  /** The task another thread of the run works on. */
  taskOf: (threadId: string) => string | null;
}

/**
 * The newest messages for one agent, a line each, in at most INBOX_CHARS. What the owner told an
 * earlier agent on the reader's task is for the reader too, as it is in the prompts.
 */
export function viewInbox(input: InboxInput): InboxView {
  const { messages, reader, seen, limit } = input;
  const { threadId, taskId } = reader;
  const isMine = (message: TeamMessage) => message.from.threadId === threadId;
  const isForReader = (message: TeamMessage): boolean => {
    if (message.to === "all" || message.to === threadId) return true;
    if (!isOwnerInstruction(message) || taskId === null) return false;
    return input.taskOf(message.to) === taskId;
  };
  const isGiven = (message: TeamMessage) => message.deliveredTo?.includes(threadId) === true;
  const wanted = messages.filter((message) =>
    seen === null
      ? isMine(message) || isForReader(message)
      : !isMine(message) && isForReader(message) && !seen.has(message.id) && !isGiven(message),
  );
  if (wanted.length === 0) {
    return { text: seen === null ? "No messages." : "No new messages.", givenByOwner: [] };
  }

  const shown = wanted.slice(-limit);
  const older = wanted.length - shown.length;
  const note = older === 0 ? "" : `(${older} older left out; all: true shows more)\n`;
  const heads = shown.map((message) => headOf(message, reader, input.now));
  const texts = shown.map(({ text }) => text.trim().replace(/\n/g, "\n  "));
  const framing = heads.reduce((sum, head) => sum + head.length + 1, note.length);
  const sizes = texts.map(({ length }) => length);
  let share = evenShare(sizes, INBOX_CHARS - framing);
  if (share !== Infinity) {
    share = evenShare(sizes, INBOX_CHARS - framing - shown.length * CUT_NOTE_CHARS);
  }
  const lines = heads.map((head, at) => `${head}${startOfText(texts[at]!, share)}`);

  const whole = new Set(shown.filter((_, at) => sizes[at]! <= share).map(({ id }) => id));
  const givenByOwner: string[] = [];
  // Stop at a gap: a cut message comes again in the next prompt, and what was said after it has to
  // follow it there, because the later one wins.
  for (const message of wanted.filter((entry) => isOwnerInstruction(entry) && !isGiven(entry))) {
    if (!whole.has(message.id)) break;
    givenByOwner.push(message.id);
  }
  return { text: `${note}${lines.join("\n")}`, givenByOwner };
}

function headOf(message: TeamMessage, { threadId }: InboxReader, now: string): string {
  const { from, to, at } = message;
  const sender =
    from.role === "user" ? "the owner" : from.threadId === threadId ? "you" : from.label;
  const receiver =
    to === "all" ? "all" : to === threadId ? "you" : to === "user" ? "the owner" : "another agent";
  return `- ${agoOf(at, now)}, ${sender} to ${receiver}: `;
}

function agoOf(at: string, now: string): string {
  const minutes = Math.floor((Date.parse(now) - Date.parse(at)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  return minutes < 120 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}
