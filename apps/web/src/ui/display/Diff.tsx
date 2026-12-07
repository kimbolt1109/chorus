import { Fragment, useState, type ReactNode } from "react";

import "./Diff.css";
import { DiffCommentButton, DiffCommentRow } from "./DiffComment";

export interface DiffRow {
  kind: "add" | "del" | "hunk" | "ctx" | "meta";
  old: number | null;
  new: number | null;
  sign: string;
  text: string;
}

export interface WordSpan {
  text: string;
  changed: boolean;
}

export type SplitRow =
  | { kind: "hunk" | "meta"; text: string }
  | {
      kind: "pair";
      left: { num: number | null; kind: "del" | "ctx" | "empty"; text: string; spans?: WordSpan[] };
      right: {
        num: number | null;
        kind: "add" | "ctx" | "empty";
        text: string;
        spans?: WordSpan[];
      };
    };

/** Parses a unified diff into numbered rows. Pure and tolerant of truncated input. */
export function parseUnifiedDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  if (diff.trim() === "") return rows;
  let old = 0;
  let newLine = 0;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk !== null) {
      old = Number(hunk[1]);
      newLine = Number(hunk[2]);
      rows.push({ kind: "hunk", old: null, new: null, sign: "", text: line });
      continue;
    }
    if (/^(---|\+\+\+|diff |index |rename |new file|deleted file|similarity )/.test(line)) {
      rows.push({ kind: "meta", old: null, new: null, sign: "", text: line });
      continue;
    }
    const sign = line[0] ?? " ";
    const text = line.slice(1);
    if (sign === "+") {
      rows.push({ kind: "add", old: null, new: newLine++, sign, text });
    } else if (sign === "-") {
      rows.push({ kind: "del", old: old++, new: null, sign, text });
    } else if (sign === " " || line === "") {
      rows.push({ kind: "ctx", old: old++, new: newLine++, sign: " ", text });
    } else if (sign === "\\") {
      rows.push({ kind: "meta", old: null, new: null, sign: "", text });
    }
  }
  return rows;
}

/** How many +/- lines a unified diff contains, for the "N files changed" summary. */
export function diffStat(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of parseUnifiedDiff(diff)) {
    if (row.kind === "add") added += 1;
    else if (row.kind === "del") removed += 1;
  }
  return { added, removed };
}

function tokenizeLine(text: string): string[] {
  return text.match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]+/g) ?? [];
}

/** Highlights changed token runs between a removed line and its replacement added line. */
export function diffLineWords(
  oldText: string,
  newText: string,
): { oldSpans: WordSpan[]; newSpans: WordSpan[] } {
  if (oldText === newText) {
    return {
      oldSpans: [{ text: oldText, changed: false }],
      newSpans: [{ text: newText, changed: false }],
    };
  }
  const a = tokenizeLine(oldText);
  const b = tokenizeLine(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const build = (tokens: string[]): WordSpan[] => {
    const spans: WordSpan[] = [];
    const head = tokens.slice(0, prefix).join("");
    const mid = tokens.slice(prefix, tokens.length - suffix).join("");
    const tail = suffix > 0 ? tokens.slice(tokens.length - suffix).join("") : "";
    if (head) spans.push({ text: head, changed: false });
    if (mid) spans.push({ text: mid, changed: true });
    if (tail) spans.push({ text: tail, changed: false });
    return spans;
  };

  return { oldSpans: build(a), newSpans: build(b) };
}

function buildUnifiedWordMap(rows: readonly DiffRow[]): Map<number, WordSpan[]> {
  const map = new Map<number, WordSpan[]>();
  let index = 0;
  while (index < rows.length) {
    if (rows[index]?.kind !== "del") {
      index += 1;
      continue;
    }
    const delStart = index;
    while (index < rows.length && rows[index]?.kind === "del") index += 1;
    const delEnd = index;
    const addStart = index;
    while (index < rows.length && rows[index]?.kind === "add") index += 1;
    const addEnd = index;

    const pairs = Math.min(delEnd - delStart, addEnd - addStart);
    for (let offset = 0; offset < pairs; offset += 1) {
      const delRow = rows[delStart + offset];
      const addRow = rows[addStart + offset];
      if (!delRow || !addRow) continue;
      const { oldSpans, newSpans } = diffLineWords(delRow.text, addRow.text);
      map.set(delStart + offset, oldSpans);
      map.set(addStart + offset, newSpans);
    }
  }
  return map;
}

/** Converts parsed unified diff rows into side-by-side rows with intra-line word highlights. */
export function buildSplitRows(rows: readonly DiffRow[]): SplitRow[] {
  const result: SplitRow[] = [];
  let index = 0;

  while (index < rows.length) {
    const row = rows[index];
    if (!row) break;
    if (row.kind === "hunk" || row.kind === "meta") {
      result.push({ kind: row.kind, text: row.text });
      index += 1;
      continue;
    }
    if (row.kind === "ctx") {
      result.push({
        kind: "pair",
        left: { num: row.old, kind: "ctx", text: row.text },
        right: { num: row.new, kind: "ctx", text: row.text },
      });
      index += 1;
      continue;
    }

    const dels: DiffRow[] = [];
    const adds: DiffRow[] = [];
    while (index < rows.length && rows[index]?.kind === "del") {
      const current = rows[index];
      if (current) dels.push(current);
      index += 1;
    }
    while (index < rows.length && rows[index]?.kind === "add") {
      const current = rows[index];
      if (current) adds.push(current);
      index += 1;
    }

    const count = Math.max(dels.length, adds.length);
    for (let offset = 0; offset < count; offset += 1) {
      const delRow = dels[offset];
      const addRow = adds[offset];
      const words = delRow && addRow ? diffLineWords(delRow.text, addRow.text) : null;
      result.push({
        kind: "pair",
        left: delRow
          ? { num: delRow.old, kind: "del", text: delRow.text, spans: words?.oldSpans }
          : { num: null, kind: "empty", text: "" },
        right: addRow
          ? { num: addRow.new, kind: "add", text: addRow.text, spans: words?.newSpans }
          : { num: null, kind: "empty", text: "" },
      });
    }
  }

  return result;
}

function renderSpans(
  text: string,
  spans: readonly WordSpan[] | undefined,
  highlightClass: "w-add" | "w-del",
): ReactNode {
  if (!spans || spans.length === 0) return text;
  return spans.map((span, index) =>
    span.changed ? (
      <span className={highlightClass} key={index}>
        {span.text}
      </span>
    ) : (
      span.text
    ),
  );
}

/** A unified or split diff table with accessible headers and intra-line word highlights. */
export function DiffView({
  diff,
  wrap,
  mode = "unified",
  onAddComment,
}: {
  diff: string;
  wrap?: boolean;
  mode?: "unified" | "split";
  /** When set, every diff line offers a `+` that anchors a comment to that line. */
  onAddComment?(info: { line: number; side: "old" | "new"; text: string }): void;
}) {
  const rows = parseUnifiedDiff(diff);
  const [target, setTarget] = useState<{ key: string; line: number; side: "old" | "new" } | null>(
    null,
  );
  const [comment, setComment] = useState("");

  function open(key: string, line: number, side: "old" | "new") {
    setTarget({ key, line, side });
    setComment("");
  }

  function close() {
    setTarget(null);
    setComment("");
  }

  function submit() {
    if (target === null || onAddComment === undefined || comment.trim() === "") return;
    onAddComment({ line: target.line, side: target.side, text: comment.trim() });
    close();
  }

  function lineAction(key: string, line: number | null, side: "old" | "new") {
    if (onAddComment === undefined || line === null) return null;
    return <DiffCommentButton line={line} side={side} onOpen={() => open(key, line, side)} />;
  }

  function commentEditor(key: string) {
    if (onAddComment === undefined || target?.key !== key) return null;
    return (
      <DiffCommentRow
        line={target.line}
        side={target.side}
        comment={comment}
        onComment={setComment}
        onCancel={close}
        onSubmit={submit}
      />
    );
  }

  if (rows.length === 0) return <p className="faint diff__none">No changes</p>;

  if (mode === "split") {
    const splitRows = buildSplitRows(rows);
    return (
      <div className={wrap ? "diff diff--split diff--wrap" : "diff diff--split"}>
        <table className="diff__body">
          <thead className="sr-only">
            <tr>
              <th scope="col">Old line</th>
              <th scope="col">Old code</th>
              <th scope="col">New line</th>
              <th scope="col">New code</th>
            </tr>
          </thead>
          <tbody>
            {splitRows.map((row, index) => {
              const key = `split-${index}`;
              return row.kind !== "pair" ? (
                <Fragment key={key}>
                  <tr
                    className={"diff__row " + row.kind}
                    data-diff-hunk={row.kind === "hunk" ? "true" : undefined}
                  >
                    <td colSpan={4} className="diff__code">
                      {row.text}
                    </td>
                  </tr>
                  {commentEditor(key)}
                </Fragment>
              ) : (
                <Fragment key={key}>
                  <tr className="diff__row diff__row--split">
                    <td className={"num diff__old diff__cell--" + row.left.kind}>
                      {lineAction(key, row.left.num, "old")}
                      {row.left.num ?? ""}
                    </td>
                    <td className={"diff__code diff__cell--" + row.left.kind}>
                      {renderSpans(row.left.text, row.left.spans, "w-del")}
                    </td>
                    <td className={"num diff__new diff__cell--" + row.right.kind}>
                      {lineAction(key, row.right.num, "new")}
                      {row.right.num ?? ""}
                    </td>
                    <td className={"diff__code diff__cell--" + row.right.kind}>
                      {renderSpans(row.right.text, row.right.spans, "w-add")}
                    </td>
                  </tr>
                  {commentEditor(key)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  const wordMap = buildUnifiedWordMap(rows);
  return (
    <div className={wrap ? "diff diff--wrap" : "diff"}>
      <table className="diff__body">
        <thead className="sr-only">
          <tr>
            <th scope="col">Old line</th>
            <th scope="col">New line</th>
            <th scope="col">Change</th>
            <th scope="col">Code</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const key = `unified-${index}`;
            const side: "old" | "new" = row.kind === "del" ? "old" : "new";
            return (
              <Fragment key={key}>
                <tr
                  className={"diff__row " + row.kind}
                  data-diff-hunk={row.kind === "hunk" ? "true" : undefined}
                >
                  <td className="num diff__old">{row.old ?? ""}</td>
                  <td className="num diff__new">{row.new ?? ""}</td>
                  <td className="diff__sign">
                    {lineAction(key, row.kind === "del" ? row.old : row.new, side)}
                    {row.sign}
                  </td>
                  <td className="diff__code">
                    {row.kind === "add"
                      ? renderSpans(row.text, wordMap.get(index), "w-add")
                      : row.kind === "del"
                        ? renderSpans(row.text, wordMap.get(index), "w-del")
                        : row.text}
                  </td>
                </tr>
                {commentEditor(key)}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
