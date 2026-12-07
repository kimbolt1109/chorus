import { describe, expect, it } from "vitest";

import { parseDelimited, previewMode } from "./FileEditor";

describe("previewMode", () => {
  it("only previews Markdown, HTML, and delimited text files", () => {
    expect(previewMode("docs/README.md")).toBe("markdown");
    expect(previewMode("notes.MARKDOWN")).toBe("markdown");
    expect(previewMode("public/index.html")).toBe("html");
    expect(previewMode("export.htm")).toBe("html");
    expect(previewMode("data/rows.csv")).toBe("table");
    expect(previewMode("data/rows.tsv")).toBe("table");
    expect(previewMode("src/app.ts")).toBeNull();
    expect(previewMode("assets/logo.png")).toBeNull();
  });
});

describe("parseDelimited", () => {
  it("reads a header row and body rows", () => {
    expect(parseDelimited("name,count\napi,3\nweb,0\n", ",")).toEqual([
      ["name", "count"],
      ["api", "3"],
      ["web", "0"],
    ]);
  });

  it("keeps quoted delimiters, escaped quotes, and newlines inside a field", () => {
    const text = 'name,note\n"api, server","said ""hi""\nthen left"\n';
    expect(parseDelimited(text, ",")).toEqual([
      ["name", "note"],
      ["api, server", 'said "hi"\nthen left'],
    ]);
  });

  it("splits tab-separated values and drops carriage returns", () => {
    expect(parseDelimited("a\tb\r\n1\t2\r\n", "\t")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("returns no rows for empty text", () => {
    expect(parseDelimited("", ",")).toEqual([]);
  });
});
