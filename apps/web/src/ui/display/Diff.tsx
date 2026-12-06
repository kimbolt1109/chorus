import { useState } from "react";

import { Icon } from "@/ui/icons/Icon";

import "./Diff.css";

interface DiffRow {
  kind: "add" | "del" | "hunk" | "ctx" | "meta";
  old: number | null;
  new: number | null;
  sign: string;
  text: string;
}

/** Parses a unified diff into numbered rows. Pure and tolerant of truncated input. */
export function parseUnifiedDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  // An empty diff is not a one-line blank change; it means nothing changed.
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

/** A unified diff: old and new line numbers, a sign column, and the code. */
export function DiffView({ diff, wrap }: { diff: string; wrap?: boolean }) {
  const rows = parseUnifiedDiff(diff);
  if (rows.length === 0) return <p className="faint diff__none">No changes</p>;
  return (
    <div className={wrap ? "diff diff--wrap" : "diff"}>
      <table className="diff__body">
        <tbody>
          {rows.map((row, index) => (
            <tr className={"diff__row " + row.kind} key={index}>
              <td className="num diff__old">{row.old ?? ""}</td>
              <td className="num diff__new">{row.new ?? ""}</td>
              <td className="diff__sign">{row.sign}</td>
              <td className="diff__code">{row.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A copy-to-clipboard button that confirms with a check instead of a toast. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={copied ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1_500);
        });
      }}
    >
      <Icon name={copied ? "check" : "copy"} />
    </button>
  );
}
