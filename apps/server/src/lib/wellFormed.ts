/**
 * The text with a sign in place of every half of a character. Cutting a text can leave half an
 * emoji, and a CLI that reads strict JSON never answers a message that has one.
 */
export function wellFormed(text: string): string {
  return text.replace(/\p{Cs}/gu, "\ufffd");
}
