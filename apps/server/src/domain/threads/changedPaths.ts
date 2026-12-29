const TITLE = "Changed files, newest first: ";
/** Held back for the line's end, which counts the files that did not fit. */
const REST_ROOM = "; and 99999 more".length;

/**
 * One line with the newest changed files that fit in `room`, each folder named once, and how many
 * more there are. Paths inside `folder` are given from there on. Null when there are none to name.
 */
export function changedPaths(
  newestFirst: readonly string[],
  folder: string | null,
  room: number,
): string | null {
  const paths = [...new Set(newestFirst.map((path) => fromFolder(path, folder)))];
  const groups = new Map<string, string[]>();
  let left = room - TITLE.length - REST_ROOM;
  let shown = 0;
  for (const path of paths) {
    const cut = path.lastIndexOf("/") + 1;
    const [directory, name] = [path.slice(0, cut), path.slice(cut)];
    const group = groups.get(directory);
    // A second name in a folder adds the braces around both.
    const cost =
      group === undefined
        ? path.length + 2
        : name.length + (group.length === 1 && directory !== "" ? 4 : 2);
    if (cost > left) break;
    left -= cost;
    shown += 1;
    if (group === undefined) groups.set(directory, [name]);
    else group.push(name);
  }
  if (shown === 0) return null;
  const named = [...groups].map(([directory, names]) =>
    names.length === 1 || directory === ""
      ? `${directory}${names.join("; ")}`
      : `${directory}{${names.join(", ")}}`,
  );
  const rest = paths.length - shown;
  return TITLE + [...named, ...(rest > 0 ? [`and ${rest} more`] : [])].join("; ");
}

function fromFolder(path: string, folder: string | null): string {
  const clean = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if (folder === null) return clean;
  const base = `${folder.replaceAll("\\", "/").replace(/\/+$/, "")}/`;
  // Windows and its CLIs do not agree on the case of a drive letter or folder.
  const inside = /^[a-z]:/i.test(base)
    ? clean.toLowerCase().startsWith(base.toLowerCase())
    : clean.startsWith(base);
  return inside ? clean.slice(base.length) : clean;
}
