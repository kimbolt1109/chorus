import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readTextOrNull(filePath: string): Promise<string | null> {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return text.startsWith("\uFEFF") ? text.slice(1) : text;
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function writeTextAtomic(
  filePath: string,
  content: string,
  options: { createInitialBackup?: boolean } = {},
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  if (options.createInitialBackup && (await fileExists(filePath))) {
    const backupPath = `${filePath}.switchboard.bak`;
    if (!(await fileExists(backupPath))) {
      await fs.copyFile(filePath, backupPath);
    }
  }

  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );

  try {
    await fs.writeFile(tempPath, content, { encoding: "utf8", mode: 0o600 });
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}
