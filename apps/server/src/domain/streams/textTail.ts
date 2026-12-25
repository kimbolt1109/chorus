/** Chunks shorter than this are merged, so tiny writes cannot grow the list without limit. */
const MERGE_BELOW_CHARS = 4_096;

/**
 * The last `limit` characters of a growing text. Appending only stores the chunk and the text is
 * joined when it is read, so output costs what it prints rather than what is already kept.
 */
export class TextTail {
  private chunks: string[] = [];
  private length = 0;

  constructor(private readonly limit: number) {}

  append(text: string): void {
    if (text.length >= this.limit) {
      this.replace(text);
      return;
    }
    const last = this.chunks.at(-1);
    if (last !== undefined && last.length < MERGE_BELOW_CHARS) {
      this.chunks[this.chunks.length - 1] = last + text;
    } else {
      this.chunks.push(text);
    }
    this.length += text.length;
    let first = this.chunks[0];
    while (first !== undefined && this.length - first.length >= this.limit) {
      this.chunks.shift();
      this.length -= first.length;
      first = this.chunks[0];
    }
  }

  replace(text: string): void {
    const kept = text.length <= this.limit ? text : text.slice(text.length - this.limit);
    this.chunks = [kept];
    this.length = kept.length;
  }

  toString(): string {
    const joined = this.chunks.join("");
    const tail = joined.length <= this.limit ? joined : joined.slice(joined.length - this.limit);
    this.chunks = [tail];
    this.length = tail.length;
    return tail;
  }
}
