import type { Council } from "@chorus/core";

import { bulletLines, councilTitle } from "./councilView";

/** The folders a project keeps its ADRs in, in the order they are looked for. */
export const ADR_FOLDERS = ["docs/adr", "docs/decisions"] as const;
export type AdrFolder = (typeof ADR_FOLDERS)[number];

/** What `files.search` returns for a path. */
export interface FileEntry {
  path: string;
  kind: "file" | "dir";
}

const MAX_SLUG = 60;

function inside(folder: string, entry: FileEntry): boolean {
  return entry.path === folder || entry.path.startsWith(`${folder}/`);
}

/**
 * The folder the ADR goes in: `docs/adr`, else `docs/decisions` when that is the one the project
 * has, else `docs/adr`. `found` holds what a search for each folder returned.
 */
export function chooseAdrFolder(found: Record<AdrFolder, readonly FileEntry[]>): AdrFolder {
  return (
    ADR_FOLDERS.find((folder) => found[folder].some((entry) => inside(folder, entry))) ??
    ADR_FOLDERS[0]
  );
}

/** One more than the highest `NNN-` file directly in `folder`, or 1 for an empty folder. */
export function nextAdrNumber(entries: readonly FileEntry[], folder: AdrFolder): number {
  let highest = 0;
  for (const entry of entries) {
    if (entry.kind !== "file" || !entry.path.startsWith(`${folder}/`)) continue;
    const name = entry.path.slice(folder.length + 1);
    if (name.includes("/")) continue;
    const match = /^(\d{3})-/.exec(name);
    if (match?.[1] !== undefined) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}

/** "Should the event store move to WAL mode?" reads "should-the-event-store-move-to-wal-mode". */
export function adrSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= MAX_SLUG) return slug === "" ? "decision" : slug;
  return (
    slug
      .slice(0, MAX_SLUG)
      .replace(/-[^-]*$/, "")
      .replace(/-+$/, "") || "decision"
  );
}

function isoDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${String(date.getFullYear())}-${month}-${day}`;
}

/** The ADR in the repository's format, from what the council decided. Null before it decides. */
export function adrText(council: Council, number: string, date: Date): string | null {
  const record = council.decision;
  if (record === null) return null;
  const { recommendation, reasons, dissent, openQuestions, nextSteps } = record.block;
  const lines = [
    `# ADR ${number}: ${councilTitle(council.question)}`,
    "",
    `Date: ${isoDay(date)}`,
    "Status: proposed",
    "",
    "## Context",
    "",
    council.question.trim(),
  ];
  const notes = (council.context ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (notes.length > 0)
    lines.push("", "Context given with the question:", "", ...bulletLines(notes));
  lines.push("", "## Decision", "", recommendation);
  if (reasons.length > 0) lines.push("", ...bulletLines(reasons));
  lines.push("", "## Consequences");
  const consequences = [
    { heading: "Open questions", items: openQuestions },
    { heading: "Next steps", items: nextSteps },
    {
      heading: "Dissent",
      items: dissent.map((entry) => `Voice ${entry.label}: ${entry.point}`),
    },
  ].filter((section) => section.items.length > 0);
  if (consequences.length === 0) lines.push("", "The council recorded none.");
  for (const section of consequences) {
    lines.push("", `${section.heading}:`, "", ...bulletLines(section.items));
  }
  return lines.join("\n") + "\n";
}

/** Where the ADR goes and what it says, given what a search found in each ADR folder. */
export function adrDraft(
  council: Council,
  found: Record<AdrFolder, readonly FileEntry[]>,
  date: Date,
): { path: string; text: string } | null {
  const folder = chooseAdrFolder(found);
  const number = String(nextAdrNumber(found[folder], folder)).padStart(3, "0");
  const text = adrText(council, number, date);
  if (text === null) return null;
  return {
    path: `${folder}/${number}-${adrSlug(councilTitle(council.question))}.md`,
    text,
  };
}
