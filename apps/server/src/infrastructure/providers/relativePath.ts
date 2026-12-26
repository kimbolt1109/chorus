import { posix, win32 } from "node:path";

/** `path` as seen from `folder`: "" for the folder itself, unchanged when it lies outside. */
export function relativeToFolder(path: string, folder: string | undefined): string {
  if (folder === undefined) return path;
  const paths = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(folder) ? win32 : posix;
  if (!paths.isAbsolute(folder) || !paths.isAbsolute(path)) return path;
  const relative = paths.relative(folder, path);
  const isOutside =
    relative === ".." || relative.startsWith(".." + paths.sep) || paths.isAbsolute(relative);
  return isOutside ? path : relative;
}
