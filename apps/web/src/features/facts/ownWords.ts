/**
 * What the owner typed themselves in a message: a review comment or a preview note puts the lines
 * it is about above it as a quote, and pasted output stands in a code block.
 */
export function ownWords(message: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of message.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (mark?.startsWith(fence) === true) fence = null;
    } else if (mark !== undefined) fence = mark;
    else if (!/^\s*>/.test(line)) kept.push(line);
  }
  return kept.join("\n").trim();
}
