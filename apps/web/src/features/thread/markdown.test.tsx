import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { inline, renderMarkdown } from "./markdown";

const render = (markdown: string): string => renderToStaticMarkup(<>{renderMarkdown(markdown)}</>);

describe("renderMarkdown", () => {
  it("renders paragraphs separated by blank lines", () => {
    expect(render("First.\n\nSecond.")).toBe("<p>First.</p><p>Second.</p>");
  });

  it("joins lines inside one paragraph", () => {
    expect(render("line one\nline two")).toMatch(/^<p>line one\s*line two<\/p>$/);
  });

  it("renders fenced code blocks via CodeBlock without interpreting HTML inside", () => {
    const html = render("```ts\nconst x = <b>not bold</b> & *raw*;\n```");

    expect(html).toContain('class="codeblock"');
    expect(html).toContain("<pre");
    expect(html).toContain("Copy");
    expect(html).toContain("&lt;b&gt;not bold&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("closes indented closing fences cleanly", () => {
    const html = render("  ```js\n  const a = 1;\n  ```\nAfter.");

    expect(html).toContain("const a = 1;");
    expect(html).toContain("<p>After.</p>");
  });

  it("closes an unterminated code block at the end of the text", () => {
    expect(render("```\nstill streaming")).toContain("still streaming");
  });

  it("renders unordered and ordered lists and switches cleanly when adjacent", () => {
    expect(render("- a\n- b")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(render("1. one\n2. two")).toBe("<ol><li>one</li><li>two</li></ol>");
    expect(render("- bullet\n1. numbered")).toBe(
      "<ul><li>bullet</li></ul><ol><li>numbered</li></ol>",
    );
  });

  it("renders GFM markdown tables with thead, tbody, alignment, and inline formatting", () => {
    const md = [
      "| Key | Value |",
      "| :--- | ---: |",
      "| `mode` | **ask** |",
      "| timeout | 15s |",
    ].join("\n");
    const html = render(md);

    expect(html).toContain('<table class="md-table">');
    expect(html).toContain("<thead>");
    expect(html).toContain("<tbody>");
    expect(html).toContain("<code>mode</code>");
    expect(html).toContain("<strong>ask</strong>");
    expect(html).toContain("text-align:right");
  });

  it("demotes headings so the page keeps one h1", () => {
    expect(render("# Title\n## Sub")).toBe("<h2>Title</h2><h3>Sub</h3>");
  });

  it("renders blockquotes", () => {
    expect(render("> quoted")).toContain("<blockquote>");
  });

  it("never turns raw HTML in prose into elements", () => {
    const html = render('<img src=x onerror="alert(1)">');

    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

describe("inline", () => {
  it("renders code spans, strong, emphasis and links", () => {
    const html = renderToStaticMarkup(<>{inline("`a` **b** *c* [d](https://example.com)")}</>);

    expect(html).toBe(
      '<code>a</code> <strong>b</strong> <em>c</em> <a href="https://example.com" target="_blank" rel="noopener noreferrer">d</a>',
    );
  });

  it("never italicizes snake_case identifiers while still supporting standalone _emphasis_", () => {
    expect(renderToStaticMarkup(<>{inline("use snake_case_identifier and foo_bar_baz")}</>)).toBe(
      "use snake_case_identifier and foo_bar_baz",
    );
    expect(renderToStaticMarkup(<>{inline("keep my__var__name literal")}</>)).toBe(
      "keep my__var__name literal",
    );
    expect(renderToStaticMarkup(<>{inline("this is _emphasized_ and (__bold__)")}</>)).toBe(
      "this is <em>emphasized</em> and (<strong>bold</strong>)",
    );
  });

  it("does not link schemes other than http(s)", () => {
    const html = renderToStaticMarkup(<>{inline("[x](javascript:alert(1))")}</>);

    expect(html).not.toContain("<a");
  });

  it("keeps unmatched markers as literal text", () => {
    expect(renderToStaticMarkup(<>{inline("2 * 3 * 4")}</>)).toBe("2 * 3 * 4");
  });
});
