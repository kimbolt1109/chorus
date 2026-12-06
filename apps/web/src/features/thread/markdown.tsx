import type { CSSProperties, ReactNode } from "react";

import { CodeBlock } from "@/ui/display/CodeBlock";

const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const SINGLE_COL_SEP_RE = /^\s*\|\s*:?-{3,}:?\s*\|\s*$/;

function isTableDelimiter(headerLine: string, sepLine: string | undefined): boolean {
  if (sepLine === undefined || !headerLine.includes("|")) return false;
  return TABLE_SEP_RE.test(sepLine) || SINGLE_COL_SEP_RE.test(sepLine);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function parseAlignments(sepLine: string): (CSSProperties["textAlign"] | undefined)[] {
  return splitTableRow(sepLine).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return undefined;
  });
}

function isClosingFence(line: string, markerChar: string, markerLen: number): boolean {
  const escaped = markerChar === "`" ? "`" : "~";
  return new RegExp(`^ {0,3}${escaped}{${markerLen},}\\s*$`).test(line);
}

/**
 * A small, safe markdown renderer for agent prose. It builds React elements directly, so
 * untrusted text can never become markup. Covers paragraphs, headings, ordered and unordered
 * lists, GFM tables, fenced code blocks (Shiki), blockquotes, and inline formatting.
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

    const fence = /^ {0,3}(`{3,}|~{3,})\s*([\w.+-]*)\s*$/.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? "```";
      const markerChar = marker[0] ?? "`";
      const language = fence[2] ?? "";
      const code: string[] = [];
      index += 1;
      while (
        index < lines.length &&
        !isClosingFence(lines[index] ?? "", markerChar, marker.length)
      ) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      index += 1;
      blocks.push(
        <CodeBlock code={code.join("\n")} language={language || undefined} key={blocks.length} />,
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

    if (isTableDelimiter(line, lines[index + 1])) {
      const headers = splitTableRow(line);
      const alignments = parseAlignments(lines[index + 1] ?? "");
      index += 2;
      const bodyRows: string[][] = [];
      while (
        index < lines.length &&
        (lines[index] ?? "").trim() !== "" &&
        (lines[index] ?? "").includes("|")
      ) {
        bodyRows.push(splitTableRow(lines[index] ?? ""));
        index += 1;
      }
      blocks.push(
        <div className="md-table-wrap" key={blocks.length}>
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((cell, col) => (
                  <th
                    key={col}
                    scope="col"
                    style={alignments[col] ? { textAlign: alignments[col] } : undefined}
                  >
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {headers.map((_, col) => (
                    <td
                      key={col}
                      style={alignments[col] ? { textAlign: alignments[col] } : undefined}
                    >
                      {inline(row[col] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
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
        const itemOrdered = /\d/.test(current[1] ?? "");
        if (itemOrdered !== ordered) break;
        const body = [current[2] ?? ""];
        index += 1;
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
      ) &&
      !isTableDelimiter(lines[index] ?? "", lines[index + 1])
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
    /(`[^`]+`)|(\*\*[^*\s](?:[^*]*[^*\s])?\*\*)|((?<![\p{L}\p{N}_])__[^_\s](?:[^_]*[^_\s])?__(?![\p{L}\p{N}_]))|(\*[^*\s](?:[^*]*[^*\s])?\*)|((?<![\p{L}\p{N}_])_[^_\s](?:[^_]*[^_\s])?_(?![\p{L}\p{N}_]))|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/gu;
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
