/** One table header or one `key = value` of a TOML text, with the range of text it takes. */
export interface TomlStatement {
  kind: "header" | "pair";
  /** The table name or key, split at its dots and without quotes. */
  path: string[];
  /** Where the statement's own line starts. */
  start: number;
  /** Just past the statement's line break, or the end of the text. */
  end: number;
  /** The value's range without surrounding space or comment; empty for a header. */
  valueStart: number;
  valueEnd: number;
}

/** The text is not TOML at this line. The message never quotes the text, which can hold a key. */
export class TomlSyntaxError extends Error {
  constructor(readonly line: number) {
    super(`line ${line} could not be read`);
  }
}

const BARE_KEY = /[A-Za-z0-9_-]+/y;
const SPACE = /[ \t]*/y;
const COMMENT = /#[^\n]*/y;

/**
 * Splits a TOML text into its headers and pairs; blank lines and comments are left out. It reads
 * far enough into a value to know where it ends, so a line inside a quoted text or a list is never
 * taken for a header.
 */
export function readTomlStatements(text: string): TomlStatement[] {
  const statements: TomlStatement[] = [];
  let at = 0;

  const fail = (offset: number): never => {
    throw new TomlSyntaxError(text.slice(0, offset).split("\n").length);
  };
  const skip = (pattern: RegExp): void => {
    pattern.lastIndex = at;
    if (pattern.test(text)) at = pattern.lastIndex;
  };
  const expect = (literal: string): void => {
    if (!text.startsWith(literal, at)) fail(at);
    at += literal.length;
  };

  const skipQuoted = (): void => {
    const from = at;
    const quote = text.charAt(at);
    const long = text.startsWith(quote.repeat(3), at);
    const close = long ? quote.repeat(3) : quote;
    at += close.length;
    while (!text.startsWith(close, at)) {
      if (at >= text.length || (!long && text[at] === "\n")) fail(from);
      at += quote === '"' && text[at] === "\\" ? 2 : 1;
    }
    at += close.length;
    // A long text may end with one or two quotes of its own right before the closing three.
    for (let extra = 0; long && extra < 2 && text[at] === quote; extra += 1) at += 1;
  };

  const readPath = (): string[] => {
    const path: string[] = [];
    for (;;) {
      skip(SPACE);
      const from = at;
      if (text[at] === '"' || text[at] === "'") {
        skipQuoted();
        path.push(unquoteToml(text.slice(from, at)));
      } else {
        skip(BARE_KEY);
        if (at === from) fail(at);
        path.push(text.slice(from, at));
      }
      skip(SPACE);
      if (text[at] !== ".") return path;
      at += 1;
    }
  };

  const skipValue = (): void => {
    const from = at;
    let depth = 0;
    while (at < text.length) {
      const char = text[at];
      if (depth === 0 && (char === "\n" || char === "\r" || char === "#")) break;
      if (char === '"' || char === "'") {
        skipQuoted();
        continue;
      }
      if (char === "#") {
        skip(COMMENT);
        continue;
      }
      if (char === "[" || char === "{") depth += 1;
      if (char === "]" || char === "}") depth -= 1;
      if (depth < 0) fail(at);
      at += 1;
    }
    if (depth > 0) fail(from);
  };

  const endLine = (): void => {
    skip(SPACE);
    skip(COMMENT);
    if (text[at] === "\r") at += 1;
    if (at >= text.length) return;
    expect("\n");
  };

  while (at < text.length) {
    const start = at;
    skip(SPACE);
    const first = text[at];
    if (first === undefined || first === "#" || first === "\n" || first === "\r") {
      endLine();
      continue;
    }
    if (first === "[") {
      const double = text.startsWith("[[", at);
      at += double ? 2 : 1;
      const path = readPath();
      expect(double ? "]]" : "]");
      const valueStart = at;
      endLine();
      statements.push({ kind: "header", path, start, end: at, valueStart, valueEnd: valueStart });
      continue;
    }
    const path = readPath();
    expect("=");
    skip(SPACE);
    const valueStart = at;
    skipValue();
    const valueEnd = valueStart + text.slice(valueStart, at).trimEnd().length;
    if (valueEnd === valueStart) fail(start);
    endLine();
    statements.push({ kind: "pair", path, start, end: at, valueStart, valueEnd });
  }
  return statements;
}

/** The text of a quoted TOML value, or the value itself when it is not quoted. */
export function unquoteToml(raw: string): string {
  const quote = raw.charAt(0);
  if (raw.length < 2 || (quote !== '"' && quote !== "'") || !raw.endsWith(quote)) return raw;
  const long = raw.length >= 6 && raw.startsWith(quote.repeat(3));
  const inner = long ? raw.slice(3, -3).replace(/^\r?\n/, "") : raw.slice(1, -1);
  if (quote === "'" || long) return inner;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "string" ? parsed : inner;
  } catch {
    return inner;
  }
}
