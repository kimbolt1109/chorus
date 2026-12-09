import { posix, win32 } from "node:path";

import { ValidationError } from "@chorus/core";

import type { FolderFlavor } from "./folderPorts.js";

/** Path arithmetic in one spelling, so Windows paths behave the same on a Linux test runner. */
export interface PathOps {
  readonly flavor: FolderFlavor;
  readonly sep: string;
  join(base: string, ...parts: string[]): string;
  /** The folder above; null at a drive root, a UNC share root and `/`. */
  parent(path: string): string | null;
  /** The last segment; the drive or share itself for a root (`C:`). */
  base(path: string): string;
  isRoot(path: string): boolean;
  /** One spelling per folder, for comparing paths: case-folded on Windows, no trailing slash. */
  key(path: string): string;
  /** Turns what the owner typed into an absolute, normalised path or throws a ValidationError. */
  resolveInput(raw: string, home: string): string;
}

export function createPathOps(flavor: FolderFlavor): PathOps {
  const impl = flavor === "win32" ? win32 : posix;
  const sep = impl.sep;

  const trimSeparators = (path: string): string => path.replace(/[\\/]+$/, "");

  const isRoot = (path: string): boolean => {
    const root = impl.parse(path).root;
    return root !== "" && trimSeparators(path) === trimSeparators(root);
  };

  const tidy = (path: string): string => {
    const normalised = impl.normalize(path);
    if (isRoot(normalised)) {
      const root = impl.parse(normalised).root;
      return root.endsWith(sep) ? root : root + sep;
    }
    return trimSeparators(normalised);
  };

  const key = (path: string): string => {
    const folded = tidy(path).normalize("NFC");
    if (flavor === "posix") return trimSeparators(folded);
    return trimSeparators(folded.replace(/\\/g, "/")).toLowerCase();
  };

  const resolveInput = (raw: string, home: string): string => {
    let text = raw.trim();
    if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
      text = text.slice(1, -1).trim();
    }
    if (text === "") throw new ValidationError("Enter a folder path");

    if (text === "~" || text.startsWith("~/") || text.startsWith("~\\")) {
      return tidy(impl.join(home, text.slice(1)));
    }

    if (flavor === "win32") {
      // A drive without a folder ("C:" or "C:code") has no current folder to hang off here, so
      // it means the top of that drive.
      const driveRelative = /^([A-Za-z]:)(?![\\/])(.*)$/.exec(text);
      if (driveRelative !== null) {
        return tidy(`${driveRelative[1] ?? ""}\\${driveRelative[2] ?? ""}`);
      }
      // "\code" belongs to the current drive; spell the drive out.
      if (/^\\(?!\\)/.test(text) || /^\/(?!\/)/.test(text)) return tidy(win32.resolve(text));
    }

    if (!impl.isAbsolute(text)) {
      throw new ValidationError(
        flavor === "win32"
          ? "Enter a full path, such as C:\\Users\\you\\code"
          : "Enter a full path, such as /home/you/code",
      );
    }
    return tidy(text);
  };

  return {
    flavor,
    sep,
    join: (base, ...parts) => tidy(impl.join(base, ...parts)),
    parent: (path) => {
      if (isRoot(path)) return null;
      const above = tidy(impl.dirname(path));
      // A relative or foreign-looking path can have nothing above it; never answer with itself.
      return above === tidy(path) ? null : above;
    },
    base: (path) => {
      if (isRoot(path)) return trimSeparators(path) || sep;
      return impl.basename(path);
    },
    isRoot,
    key,
    resolveInput,
  };
}
