/** Pure helpers behind the Add project folder picker: what the text means and how paths read. */

export type PickerMode = "places" | "search" | "complete";

export interface Crumb {
  label: string;
  /** Where clicking this segment goes. */
  path: string;
}

/** A path looks like one when it has a separator or drive colon, or starts with `~`. */
export function isPathLike(text: string): boolean {
  return /[\\/:]/.test(text) || text.startsWith("~");
}

/** Empty text shows places, a word searches, a path completes. */
export function pickerMode(text: string): PickerMode {
  const trimmed = text.trim();
  if (trimmed === "") return "places";
  return isPathLike(trimmed) ? "complete" : "search";
}

/** `C:\code\ap` is the folder `C:\code\` and the start of a name, `ap`. */
export function splitTypedPath(text: string): { dir: string; prefix: string } {
  const trimmed = text.trimStart();
  const cut = Math.max(
    trimmed.lastIndexOf("\\"),
    trimmed.lastIndexOf("/"),
    trimmed.lastIndexOf(":"),
  );
  if (cut < 0) return { dir: trimmed, prefix: "" };
  return { dir: trimmed.slice(0, cut + 1), prefix: trimmed.slice(cut + 1) };
}

export function separatorOf(path: string): "\\" | "/" {
  return path.includes("\\") ? "\\" : "/";
}

/** The folder the text names, without trailing slashes; null while the text is a search. */
export function typedFolder(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "" || !isPathLike(trimmed)) return null;
  if (/^[A-Za-z]:[\\/]*$/.test(trimmed)) return `${trimmed.slice(0, 2)}\\`;
  if (/^[\\/]+$/.test(trimmed)) return trimmed.startsWith("/") ? "/" : "\\";
  return trimmed.replace(/[\\/]+$/, "");
}

/** The last segment of a path; empty for a drive or the top of a disk. */
export function folderNameOf(path: string): string {
  const segments = path.split(/[\\/]+/).filter((part) => part !== "");
  const last = segments.at(-1) ?? "";
  return /^[A-Za-z]:$/.test(last) ? "" : last;
}

/**
 * What Tab adds to the typed name: the longest start the folders share, ignoring case, when it is
 * longer than what is typed. A single folder completes in full. Null when there is nothing to add.
 */
export function commonStart(prefix: string, names: readonly string[]): string | null {
  const first = names[0];
  if (first === undefined) return null;
  let length = first.length;
  for (const name of names.slice(1)) {
    let shared = 0;
    while (
      shared < length &&
      shared < name.length &&
      first[shared]?.toLowerCase() === name[shared]?.toLowerCase()
    ) {
      shared += 1;
    }
    length = shared;
  }
  return length > prefix.length ? first.slice(0, length) : null;
}

/** The path split into clickable segments: `C:\Users\me` is `C:`, `Users`, `me`. */
export function breadcrumbs(path: string): Crumb[] {
  const sep = separatorOf(path);
  const unc = /^\\\\[^\\/]+[\\/][^\\/]+/.exec(path);
  const drive = /^[A-Za-z]:/.exec(path);
  let label: string;
  let top: string;
  let rest: string;
  if (unc !== null) {
    label = unc[0];
    top = `${unc[0]}\\`;
    rest = path.slice(unc[0].length);
  } else if (drive !== null) {
    label = drive[0];
    top = `${drive[0]}\\`;
    rest = path.slice(2);
  } else {
    label = "/";
    top = "/";
    rest = path;
  }
  const crumbs: Crumb[] = [{ label, path: top }];
  let current = top;
  for (const part of rest.split(/[\\/]+/).filter((segment) => segment !== "")) {
    current = current.endsWith(sep) ? current + part : current + sep + part;
    crumbs.push({ label: part, path: current });
  }
  return crumbs;
}

/** The key the server compares project paths by: slashes alike, no trailing slash, drive case folded. */
export function pathKey(path: string): string {
  const slashed = path.trim().replace(/\\/g, "/");
  const trimmed = /^[/]+$/.test(slashed) ? "/" : slashed.replace(/\/+$/, "");
  return /^[a-zA-Z]:/.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

export function isAddedFolder(folder: string, projects: ReadonlyArray<{ path: string }>): boolean {
  const key = pathKey(folder);
  return projects.some((project) => pathKey(project.path) === key);
}
