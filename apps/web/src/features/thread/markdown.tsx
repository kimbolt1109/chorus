import type { ReactNode } from "react";

/**
 * A small, safe markdown renderer for agent prose. It builds React elements directly, so
 * untrusted text can never become markup. Covers what coding agents emit in practice:
 * paragraphs, headings, ordered and unordered lists, fenced code blocks, blockquotes,
 * and inline code, strong, emphasis and links.
 */
export function renderMarkdown(markdown: string): ReactNode[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (line.trim() === "") {
      index += 1;
      continue;
    }

    const fence = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)\s*$/.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? "";
      const language = fence[2] ?? "";
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").startsWith(marker)) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      index += 1; // the closing fence, or past the end for an unterminated block
      blocks.push(
        <pre className="codeblock__pre" data-lang={language || undefined} key={blocks.length}>
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      const level = heading[1]?.length ?? 1;
      const Heading = `h${Math.min(level + 1, 6)}` as "h3";
      blocks.push(<Heading key={blocks.length}>{inline(heading[2] ?? "")}</Heading>);
      index += 1;
      continue;
    }

    if (/^ {0,3}>\s?/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^ {0,3}>\s?/.test(lines[index] ?? "")) {
        quoted.push((lines[index] ?? "").replace(/^ {0,3}>\s?/, ""));
        index += 1;
      }
      blocks.push(<blockquote key={blocks.length}>{renderMarkdown(quoted.join("\n"))}</blockquote>);
      continue;
    }

    const listMatch = /^ {0,3}([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch !== null) {
      const ordered = /\d/.test(listMatch[1] ?? "");
      const items: ReactNode[] = [];
      while (index < lines.length) {
        const current = /^ {0,3}([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index] ?? "");
        if (current === null) break;
        const body = [current[2] ?? ""];
        index += 1;
        // Continuation lines are indented under the bullet.
        while (
          index < lines.length &&
          /^\s{2,}\S/.test(lines[index] ?? "") &&
          !/^ {0,3}([-*+]|\d+[.)])\s+/.test(lines[index] ?? "")
        ) {
          body.push((lines[index] ?? "").trim());
          index += 1;
        }
        items.push(<li key={items.length}>{inline(body.join(" "))}</li>);
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(<List key={blocks.length}>{items}</List>);
      continue;
    }

    const paragraph: string[] = [line];
    index += 1;
    while (
      index < lines.length &&
      (lines[index] ?? "").trim() !== "" &&
      !/^(#{1,6}\s| {0,3}(`{3,}|~{3,})| {0,3}>\s?| {0,3}([-*+]|\d+[.)])\s+)/.test(
        lines[index] ?? "",
      )
    ) {
      paragraph.push(lines[index] ?? "");
      index += 1;
    }
    blocks.push(<p key={blocks.length}>{inline(paragraph.join("\n"))}</p>);
  }

  return blocks;
}

/** Inline rules: code spans first so their contents stay literal, then strong, emphasis, links. */
export function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    if (start > last) nodes.push(text.slice(last, start));
    const [whole, code, strongStar, strongUnder, emStar, emUnder, link, href] = match;
    if (code !== undefined) nodes.push(<code key={nodes.length}>{code.slice(1, -1)}</code>);
    else if (strongStar !== undefined || strongUnder !== undefined)
      nodes.push(<strong key={nodes.length}>{(strongStar ?? strongUnder)?.slice(2, -2)}</strong>);
    else if (emStar !== undefined || emUnder !== undefined)
      nodes.push(<em key={nodes.length}>{(emStar ?? emUnder)?.slice(1, -1)}</em>);
    else if (link !== undefined && href !== undefined)
      nodes.push(
        <a key={nodes.length} href={href} target="_blank" rel="noopener noreferrer">
          {link.slice(1, link.indexOf("]("))}
        </a>,
      );
    else nodes.push(whole);
    last = start + whole.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}
