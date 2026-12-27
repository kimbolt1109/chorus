import { randomBytes } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { ConflictError, NotFoundError } from "@chorus/core";

import type {
  InstructionFile,
  InstructionFileName,
  InstructionFilesPort,
} from "@/domain/projectFacts/projectFactsPorts.js";

const MAX_BYTES = 512 * 1024;
const OWNER_WRITE = 0o200;
/** What Windows answers while another program holds a file open. */
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * The rules files at the top of a project. Every agent follows what they say, so only a plain file
 * of that folder is read or written: a link could lead a write out of the project.
 */
export class InstructionFiles implements InstructionFilesPort {
  async read(folder: string, name: InstructionFileName): Promise<InstructionFile> {
    return readPlainFile(await realFolder(folder), name);
  }

  async replace(
    folder: string,
    name: InstructionFileName,
    { before, after }: { readonly before: Uint8Array | null; readonly after: Uint8Array },
  ): Promise<boolean> {
    const root = await realFolder(folder);
    const temp = join(root, `.uriel-${randomBytes(8).toString("hex")}.tmp`);
    try {
      const mode = await writableMode(root, name);
      const handle = await open(temp, "wx", mode);
      try {
        await handle.writeFile(after);
        await handle.chmod(mode);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Read last, so that hardly any time is left for a change that nobody would see.
      const now = await readPlainFile(root, name);
      if (now.state === "refused") throw new ConflictError(now.reason);
      const isSame =
        now.state === "found"
          ? before !== null && Buffer.from(before).equals(now.bytes)
          : before === null;
      if (!isSame) return false;
      await rename(temp, join(root, now.state === "found" ? now.name : name));
      return true;
    } catch (error) {
      if (BUSY.has(codeOf(error))) {
        throw new ConflictError(
          `${name} could not be written. It may be open in another program, or the folder is read-only.`,
        );
      }
      throw error;
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }
}

async function writableMode(root: string, name: InstructionFileName): Promise<number> {
  const info = await statOrNull(join(root, name));
  if (info === null) return 0o644;
  if ((info.mode & OWNER_WRITE) === 0) throw new ConflictError(`${name} is read-only.`);
  return info.mode & 0o777;
}

async function readPlainFile(root: string, name: InstructionFileName): Promise<InstructionFile> {
  const path = join(root, name);
  const refuse = (reason: string) => ({ state: "refused", reason }) as const;
  const info = await statOrNull(path);
  if (info === null) return { state: "missing" };
  const isLink = refuse(`${name} is a link to another file. Uriel does not write through links.`);
  if (info.isSymbolicLink() || info.nlink > 1) return isLink;
  if (!info.isFile()) return refuse(`${name} is not a file.`);
  if (info.size > MAX_BYTES) return refuse(`${name} is too large for Uriel to change.`);
  try {
    const real = await realpath(path);
    if (dirname(real) !== root) return isLink;
    return { state: "found", name: basename(real), bytes: await readFile(real) };
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { state: "missing" };
    throw error;
  }
}

async function realFolder(folder: string): Promise<string> {
  try {
    return await realpath(folder);
  } catch (error) {
    if (codeOf(error) === "ENOENT") throw new NotFoundError("Project folder", folder);
    throw error;
  }
}

async function statOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
}

function codeOf(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : "";
}
