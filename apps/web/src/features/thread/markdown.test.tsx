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

  it("renders fenced code blocks without interpreting their contents", () => {
    const html = render("```ts\nconst x = <b>not bold</b> & *raw*;\n```");

    expect(html).toContain("<pre");
    expect(html).toContain("&lt;b&gt;not bold&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("closes an unterminated code block at the end of the text", () => {
    expect(render("```\nstill streaming")).toContain("still streaming");
  });

  it("renders unordered and ordered lists", () => {
    expect(render("- a\n- b")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(render("1. one\n2. two")).toBe("<ol><li>one</li><li>two</li></ol>");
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

  it("does not link schemes other than http(s)", () => {
    const html = renderToStaticMarkup(<>{inline("[x](javascript:alert(1))")}</>);

    expect(html).not.toContain("<a");
  });

  it("keeps unmatched markers as literal text", () => {
    expect(renderToStaticMarkup(<>{inline("2 * 3 * 4")}</>)).toBe("2 * 3 * 4");
  });
});
