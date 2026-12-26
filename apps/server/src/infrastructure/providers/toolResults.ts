import type { TurnItem } from "@chorus/core";

import { previewStart, PREVIEW_MAX } from "./toolPreviews.js";

type ToolCall = Extract<TurnItem, { type: "tool_call" }>;

const FAILURE_MAX = 4096;
/** A data URL inside a longer text. Each part is bounded, so a near miss stays cheap. */
const EMBEDDED_DATA_URL =
  /data:([\w.+-]{1,64}\/[\w.+-]{1,64})(?:;[\w.+-]{1,64}=[\w.+%-]{1,128}){0,4};base64,([A-Za-z0-9+/]+={0,2})/g;
/** How the base64 of common image files begins. */
const IMAGE_STARTS: ReadonlyArray<readonly [string, string]> = [
  ["iVBOR", "image/png"],
  ["/9j/", "image/jpeg"],
  ["R0lGOD", "image/gif"],
  ["UklGR", "image/webp"],
];

/** A tool's input or result as text: strings as they are, anything else as JSON without base64. */
export function valueText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return dataUrlMarker(value) ?? value;
  try {
    return JSON.stringify(value, (_key, entry: unknown) =>
      typeof entry === "string" ? (dataUrlMarker(entry) ?? entry) : (blockMedia(entry) ?? entry),
    );
  } catch {
    return undefined;
  }
}

/** What a tool returned. A list of content blocks reads as their text, one after the other. */
export function resultText(result: unknown): string | undefined {
  if (!Array.isArray(result)) return valueText(result);
  if (result.length === 0) return undefined;
  if (!result.every((block) => isRecord(block) && typeof block.type === "string"))
    return valueText(result);
  return result.map((block: unknown) => blockText(block) ?? valueText(block)).join("\n");
}

/** Says what a file is and how large, like `[image/png, 118 KB]`, in place of its base64. */
export function mediaMarker(mime: string | undefined, base64: string): string {
  const known = mime ?? IMAGE_STARTS.find(([start]) => base64.startsWith(start))?.[1] ?? "image";
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const bytes = Math.floor((base64.length * 3) / 4) - padding;
  const size =
    bytes < 1024
      ? `${bytes} bytes`
      : bytes < 1024 * 1024
        ? `${Math.round(bytes / 1024)} KB`
        : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `[${known}, ${size}]`;
}

/** The result fields of a tool row, with a mark when the result is longer than its preview. */
export function resultFields(
  text: string | undefined,
): Pick<ToolCall, "resultPreview" | "resultTruncated"> {
  if (text === undefined || text === "") return {};
  const shown = text.replace(EMBEDDED_DATA_URL, (_url, mime: string, base64: string) =>
    mediaMarker(mime, base64),
  );
  return {
    resultPreview: previewStart(shown),
    ...(shown.length > PREVIEW_MAX ? { resultTruncated: true } : {}),
  };
}

/** Why an edit failed, in the CLI's own words. */
export function failureFields(
  reason: string | undefined,
): Pick<Extract<TurnItem, { type: "file_change" }>, "failure"> {
  const text = reason?.trim() ?? "";
  return text === "" ? {} : { failure: previewStart(text, FAILURE_MAX) };
}

/** The text, media or address of one content block; undefined for a kind nobody can read. */
export function blockText(block: unknown): string | undefined {
  if (!isRecord(block)) return undefined;
  if (typeof block.text === "string") return block.text;
  const media = blockMedia(block);
  if (media !== undefined) return media;
  if (isRecord(block.resource)) return blockText(block.resource) ?? stringOf(block.resource.uri);
  const address = block.imageUrl ?? block.image_url ?? block.audioUrl ?? block.audio_url;
  const url = stringOf(address ?? block.url ?? block.uri);
  return url === undefined ? undefined : (dataUrlMarker(url) ?? url);
}

function blockMedia(block: unknown): string | undefined {
  if (!isRecord(block)) return undefined;
  const source = isRecord(block.source) ? block.source : block;
  const base64 = stringOf(source.data) ?? stringOf(source.blob);
  const mime = stringOf(source.media_type) ?? stringOf(source.mimeType);
  return base64 !== undefined && mime !== undefined && isBinary(mime, base64)
    ? mediaMarker(mime, base64)
    : undefined;
}

/** Other data can carry a type too, such as `{ data: "plain words", mimeType: "text/plain" }`. */
function isBinary(mime: string, data: string): boolean {
  return !mime.startsWith("text/") && /^[A-Za-z0-9+/\s]+={0,2}$/.test(data.slice(0, 100));
}

/** Any text can come from a tool, so the header is read without a pattern that could backtrack. */
function dataUrlMarker(text: string): string | undefined {
  if (!text.startsWith("data:")) return undefined;
  const comma = text.indexOf(",");
  const header = text.slice("data:".length, Math.max(comma, 0));
  if (!header.endsWith(";base64")) return undefined;
  return mediaMarker(/^[\w.+-]+\/[\w.+-]+/.exec(header)?.[0], text.slice(comma + 1));
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
