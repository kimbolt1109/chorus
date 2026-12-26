import type { TurnItem } from "@chorus/core";

type ToolCall = Extract<TurnItem, { type: "tool_call" }>;

/** The longest preview an item may carry. */
export const PREVIEW_MAX = 16_384;

/** The start of a text: what a reader wants of a file or a search. */
export function previewStart(text: string, max = PREVIEW_MAX): string {
  return text.length <= max ? text : copied(text.slice(0, max));
}

/** The end of a text: what a reader wants of a command's output. */
export function previewEnd(text: string): string {
  return text.length <= PREVIEW_MAX ? text : copied(text.slice(-PREVIEW_MAX));
}

/** The result fields of a tool row, with a mark when the result is longer than its preview. */
export function resultFields(
  text: string | undefined,
): Pick<ToolCall, "resultPreview" | "resultTruncated"> {
  if (text === undefined || text === "") return {};
  return {
    resultPreview: previewStart(text),
    ...(text.length > PREVIEW_MAX ? { resultTruncated: true } : {}),
  };
}

/**
 * A slice of a long string keeps the whole string in memory, so a preview is copied out of it.
 * Half of a character at either end of the cut is dropped.
 */
function copied(slice: string): string {
  const whole = slice.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
  return Buffer.from(whole, "utf16le").toString("utf16le");
}
