/** How long `text` is as one argument on a Windows command line, with its quotes and escapes. */
export function quotedLength(text: string): number {
  let length = text.length + 2;
  let backslashes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    // Backslashes are written twice only where a quote follows them.
    if (char === '"') length += backslashes + 1;
    backslashes = 0;
  }
  return length + backslashes;
}
