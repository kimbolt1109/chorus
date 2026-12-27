import { errorMessage, SERVER_UNAVAILABLE } from "@/domain/mcpHub/mcpMessages.js";
import type { LineSplitter } from "@/infrastructure/process/lineSplitter.js";

/** About 8 MB: what a session may get in one answer, and what Uriel holds of one line. */
export const MAX_MESSAGE_LENGTH = 8 * 1024 * 1024;

const NEW_LINE = "\n";

/**
 * Cuts a server's output into its messages. One that is too long is not kept: the answer to that
 * call becomes an error, and every other message of the server arrives as usual.
 */
export class BoundedMessages implements LineSplitter {
  private pending: string[] = [];
  private length = 0;
  /** Set while the line is too long: reads whose answer it is, and keeps nothing else. */
  private reader: MessageHeadReader | null = null;

  constructor(private readonly limit: number = MAX_MESSAGE_LENGTH) {}

  add(chunk: string): string[] {
    const lines: string[] = [];
    let start = 0;
    for (let end = chunk.indexOf(NEW_LINE); end >= 0; end = chunk.indexOf(NEW_LINE, start)) {
      this.keep(chunk.slice(start, end));
      lines.push(...this.take());
      start = end + 1;
    }
    if (start < chunk.length) this.keep(chunk.slice(start));
    return lines;
  }

  end(): string[] {
    return this.length === 0 ? [] : this.take();
  }

  private keep(piece: string): void {
    this.length += piece.length;
    if (this.reader === null && this.length <= this.limit) {
      this.pending.push(piece);
      return;
    }
    if (this.reader === null) {
      this.reader = new MessageHeadReader();
      for (const earlier of this.pending) this.reader.read(earlier);
      this.pending = [];
    }
    this.reader.read(piece);
  }

  private take(): string[] {
    const { pending, reader } = this;
    this.pending = [];
    this.length = 0;
    this.reader = null;
    if (reader === null) return [pending.join("")];
    const id = reader.answeredId();
    if (id === null) return [];
    const megabytes = Math.round(this.limit / 1024 / 1024);
    const text = `The result is larger than ${megabytes} MB. Ask the tool for less at a time.`;
    return [JSON.stringify(errorMessage(id, SERVER_UNAVAILABLE, text))];
  }
}

const QUOTE = 0x22;
const COLON = 0x3a;
const COMMA = 0x2c;
const BACKSLASH = 0x5c;
const OPENS = new Set([0x5b, 0x7b]);
const CLOSES = new Set([0x5d, 0x7d]);
/** Longer than any id a server is given here, or the name of any field that matters. */
const MAX_WORD = 100;

/** Finds the `id` of a JSON-RPC message of any size, piece by piece, without keeping it. */
class MessageHeadReader {
  private depth = 0;
  private inString = false;
  private escaped = false;
  /** The field whose value is being read; null while its name is. */
  private field: string | null = null;
  private word = "";
  private id: string | null = null;
  private hasMethod = false;

  read(piece: string): void {
    for (let index = 0; index < piece.length; index += 1) {
      const code = piece.charCodeAt(index);
      if (this.inString) this.readInString(code);
      else this.readOutside(code);
    }
  }

  /** The id when this is an answer to a call; null for a request or a notification of the server. */
  answeredId(): string | number | null {
    if (this.hasMethod || this.id === null) return null;
    try {
      const id: unknown = JSON.parse(this.id);
      return typeof id === "string" || typeof id === "number" ? id : null;
    } catch {
      return null;
    }
  }

  private readInString(code: number): void {
    this.keep(code);
    if (this.escaped) this.escaped = false;
    else if (code === BACKSLASH) this.escaped = true;
    else if (code === QUOTE) this.inString = false;
  }

  private readOutside(code: number): void {
    if (this.depth === 1 && (code === COMMA || CLOSES.has(code))) this.finishField();
    else if (this.depth === 1 && code === COLON && this.field === null) {
      this.field = this.word.trim();
      this.word = "";
    } else this.keep(code);
    if (code === QUOTE) this.inString = true;
    else if (OPENS.has(code)) this.depth += 1;
    else if (CLOSES.has(code)) this.depth -= 1;
  }

  private keep(code: number): void {
    if (this.depth !== 1 || this.word.length > MAX_WORD) return;
    this.word += String.fromCharCode(code);
  }

  private finishField(): void {
    if (this.field === '"id"') this.id = this.word.trim();
    else if (this.field === '"method"') this.hasMethod = true;
    this.field = null;
    this.word = "";
  }
}
