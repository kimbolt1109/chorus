/** The old and the new text a unified patch shows, one list of lines per hunk. */

export interface SideLine {
  text: string;
  /** Removed, on the old side; added, on the new one. */
  changed: boolean;
  /** The side of a merge conflict the line stood in; null outside one and on the new side. */
  conflict: "ours" | "base" | "theirs" | null;
}

export interface PatchSides {
  old: SideLine[][];
  new: SideLine[][];
}

/**
 * Conflict markers on the old side are not lines of either version, so they are left out; the lines
 * between them say which side they came from.
 */
export function patchSides(patch: string): PatchSides {
  const sides: PatchSides = { old: [], new: [] };
  let before: SideLine[] | null = null;
  let after: SideLine[] = [];
  let conflict: SideLine["conflict"] = null;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      before = [];
      after = [];
      sides.old.push(before);
      sides.new.push(after);
      continue;
    }
    const sign = line[0];
    // Everything before the first hunk is the patch's header.
    if (before === null || (sign !== "+" && sign !== "-" && sign !== " ")) continue;
    const text = line.slice(1);
    const changed = sign !== " ";
    if (sign !== "-") after.push({ text, changed, conflict: null });
    if (sign === "+") continue;
    const entered = conflictMarker(conflict, text);
    if (entered === undefined) before.push({ text, changed, conflict });
    else conflict = entered;
  }
  return sides;
}

/** Where a marker line leads; undefined when the line is not a marker here. */
function conflictMarker(
  conflict: SideLine["conflict"],
  text: string,
): SideLine["conflict"] | undefined {
  if (conflict === null) return /^<{7}(?: |$)/.test(text) ? "ours" : undefined;
  if (/^>{7}(?: |$)/.test(text)) return null;
  if (conflict === "ours" && /^\|{7}(?: |$)/.test(text)) return "base";
  if (conflict !== "theirs" && text === "=======") return "theirs";
  return undefined;
}
