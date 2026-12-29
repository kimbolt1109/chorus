/** Cuts the output of a program into lines, however the pieces arrive. */
export interface LineSplitter {
  /** The lines that `chunk` completes. */
  add(chunk: string): string[];
  /** What was left without a line end. */
  end(): string[];
}

/** Keeps every line whole, however long it is. */
export class WholeLines implements LineSplitter {
  /** The unfinished line, joined only once its end arrives. */
  private pending: string[] = [];

  add(chunk: string): string[] {
    const lines: string[] = [];
    let start = 0;
    for (let end = chunk.indexOf("\n"); end >= 0; end = chunk.indexOf("\n", start)) {
      this.pending.push(chunk.slice(start, end));
      lines.push(this.take());
      start = end + 1;
    }
    if (start < chunk.length) this.pending.push(chunk.slice(start));
    return lines;
  }

  end(): string[] {
    return this.pending.length === 0 ? [] : [this.take()];
  }

  private take(): string {
    const line = this.pending.join("");
    this.pending = [];
    return line.endsWith("\r") ? line.slice(0, -1) : line;
  }
}
