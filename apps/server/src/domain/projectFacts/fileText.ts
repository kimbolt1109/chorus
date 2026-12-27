type Encoding = "utf-8" | "utf-16le" | "utf-16be";

/** The text of a file and how to write it back. A byte order mark stays part of the text. */
export interface FileText {
  readonly text: string;
  readonly encoding: Encoding;
}

/** Null when the encoding is not known for sure, so that a file is never written back damaged. */
export function decodeText(bytes: Uint8Array): FileText | null {
  const encoding = encodingOf(bytes);
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  const decoded = { text, encoding };
  return !text.includes("\0") && encodeText(decoded).equals(bytes) ? decoded : null;
}

export function encodeText({ text, encoding }: FileText): Buffer {
  if (encoding === "utf-8") return Buffer.from(text, "utf8");
  const bytes = Buffer.from(text, "utf16le");
  return encoding === "utf-16be" ? bytes.swap16() : bytes;
}

function encodingOf(bytes: Uint8Array): Encoding {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return "utf-8";
}
