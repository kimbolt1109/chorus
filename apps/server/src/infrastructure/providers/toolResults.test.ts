import { describe, expect, it } from "vitest";

import { PREVIEW_MAX } from "./toolPreviews.js";
import { failureFields, mediaMarker, resultFields, resultText, valueText } from "./toolResults.js";

const PNG = `iVBORw0KGgo${"A".repeat(161_100)}`;

describe("tool results", () => {
  it("shows text as it is, other values as JSON and nothing as undefined", () => {
    expect(valueText("text")).toBe("text");
    expect(valueText({ a: 1 })).toBe('{"a":1}');
    expect(valueText(undefined)).toBeUndefined();
    expect(valueText(null)).toBeUndefined();
    expect(valueText(10n)).toBeUndefined();
  });

  it("names the kind and size of an image instead of its data", () => {
    expect(mediaMarker("image/png", PNG)).toBe("[image/png, 118 KB]");
    expect(mediaMarker(undefined, PNG)).toBe("[image/png, 118 KB]");
    expect(mediaMarker(undefined, "/9j/4AAQ")).toBe("[image/jpeg, 6 bytes]");
    expect(mediaMarker(undefined, "AAAA")).toBe("[image, 3 bytes]");
    expect(mediaMarker("application/pdf", "A".repeat(4_000_000))).toBe("[application/pdf, 2.9 MB]");
  });

  it.each([
    ["Claude", { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }],
    ["MCP", { type: "image", data: PNG, mimeType: "image/png" }],
    ["Codex tools", { type: "inputImage", imageUrl: `data:image/png;base64,${PNG}` }],
    ["Codex functions", { type: "input_image", image_url: `data:image/png;base64,${PNG}` }],
    ["OpenCode", { type: "file", mime: "image/png", url: `data:image/png;base64,${PNG}` }],
  ])("replaces an image block of %s, alone and inside other data", (_source, block) => {
    expect(resultText([{ type: "text", text: "Here it is" }, block])).toBe(
      "Here it is\n[image/png, 118 KB]",
    );
    const nested = valueText({ output: "done", attachments: [block] }) ?? "";
    expect(nested).toContain("[image/png, 118 KB]");
    expect(nested.length).toBeLessThan(300);
  });

  it("reads a long text that only starts like a data URL without stalling the server", () => {
    const text = `data:a/${"a".repeat(60_000)}`;
    const started = performance.now();
    expect(valueText(text)).toBe(text);
    expect(resultText([{ type: "image", url: text }])).toBe(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    ["data:image/png;base64,AAAA", "[image/png, 3 bytes]"],
    ["data:image/svg+xml;charset=utf-8;base64,AAAA", "[image/svg+xml, 3 bytes]"],
    ["data:;base64,AAAA", "[image, 3 bytes]"],
    ["data:image/svg+xml,<svg/>", "data:image/svg+xml,<svg/>"],
    ["data: one, two;base64,AAAA", "data: one, two;base64,AAAA"],
    ["data:image/png;base64", "data:image/png;base64"],
  ])("replaces only the base64 kind of data URL: %s", (url, shown) => {
    expect(valueText(url)).toBe(shown);
  });

  it("leaves data alone that only looks like media", () => {
    const text = { data: "plain words", mimeType: "text/plain" };
    const json = { data: '{"a":1}', mimeType: "application/json" };
    expect(valueText({ text, json })).toBe(JSON.stringify({ text, json }));
  });

  it("joins text blocks and keeps the text or address of a resource", () => {
    expect(
      resultText([
        { type: "text", text: "Title: A bug" },
        { type: "resource", resource: { uri: "file:///a.md", text: "body" } },
        { type: "resource_link", uri: "https://example.com/b", name: "b" },
        { type: "image", url: "https://example.com/c.png" },
        { type: "tool_reference", tool_name: "Later" },
      ]),
    ).toBe(
      'Title: A bug\nbody\nhttps://example.com/b\nhttps://example.com/c.png\n{"type":"tool_reference","tool_name":"Later"}',
    );
    expect(resultText([1, 2])).toBe("[1,2]");
    expect(resultText([])).toBeUndefined();
    expect(resultText("plain")).toBe("plain");
    expect(resultText({ matched: true })).toBe('{"matched":true}');
  });

  it("marks a result only when part of it is left out", () => {
    expect(resultFields("short")).toEqual({ resultPreview: "short" });
    expect(resultFields("")).toEqual({});
    expect(resultFields(undefined)).toEqual({});
    expect(resultFields("y".repeat(PREVIEW_MAX + 1))).toEqual({
      resultPreview: "y".repeat(PREVIEW_MAX),
      resultTruncated: true,
    });
  });

  it("names an image whose data URL is part of a longer result", () => {
    const url = `data:image/png;base64,${PNG}`;
    expect(resultFields(JSON.stringify({ shot: url, ok: true }))).toEqual({
      resultPreview: '{"shot":"[image/png, 118 KB]","ok":true}',
    });
    expect(resultFields(`<img src="${url}"> <img src='${url}'>`)).toEqual({
      resultPreview: `<img src="[image/png, 118 KB]"> <img src='[image/png, 118 KB]'>`,
    });
    const words = "Use data:image/png;base64, then the bytes, or data:image/svg+xml,<svg/>";
    expect(resultFields(words)).toEqual({ resultPreview: words });
  });

  it("looks for data URLs in a long result without stalling the server", () => {
    const text = "data:a/".repeat(50_000) + `data:a/${"a;b=".repeat(50_000)}`;
    const started = performance.now();
    expect(resultFields(text).resultTruncated).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("keeps a failure reason short and leaves out an empty one", () => {
    expect(failureFields(" String to replace not found \n")).toEqual({
      failure: "String to replace not found",
    });
    expect(failureFields(undefined)).toEqual({});
    expect(failureFields("  ")).toEqual({});
    expect(failureFields("x".repeat(5000)).failure).toHaveLength(4096);
  });
});
