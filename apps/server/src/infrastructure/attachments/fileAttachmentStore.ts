import { randomUUID } from "node:crypto";
import { readdirSync, rmSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";

import { AttachmentSchema, ValidationError, type Attachment } from "@chorus/core";
import { z } from "zod";

import type {
  AttachmentFilesPort,
  AttachmentStorePort,
  StoredAttachment,
  StoredUpload,
  Uploader,
} from "@/domain/attachments/attachmentPort.js";

export const DEFAULT_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const SAFE_ATTACHMENT_ID = /^[a-zA-Z0-9_-]{1,128}$/;
/** The names this store gives its files; nothing else in the folder is ever listed or deleted. */
const OWN_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\.meta\.json)?$/;
const MAX_FILENAME_LENGTH = 255;

const AttachmentMetaSchema = z.object({
  name: z.string().min(1),
  mimeType: z.string().min(1),
  /** The paired device it came from; absent for the host. */
  deviceId: z.string().optional(),
});

export interface FileAttachmentStoreOptions {
  dataDir: string;
  newId?: () => string;
  maxBytes?: number;
}

export class FileAttachmentStore implements AttachmentStorePort, AttachmentFilesPort {
  private readonly dir: string;
  private readonly newId: () => string;
  private readonly maxBytes: number;
  /** Uploads with a total limit go one after the other, so each one sees the bytes before it. */
  private limitedUploads: Promise<unknown> = Promise.resolve();

  constructor(options: FileAttachmentStoreOptions) {
    this.dir = resolve(options.dataDir, "attachments");
    this.newId = options.newId ?? (() => randomUUID());
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  }

  save(
    input: { name: string; mimeType: string; bytes: Uint8Array },
    uploader?: Uploader,
  ): Promise<Attachment> {
    const limit = uploader?.maxTotalBytes ?? null;
    if (uploader === undefined || limit === null) return this.write(input, uploader?.deviceId);
    const saved = this.limitedUploads.then(async () => {
      const stored = await this.bytesFrom(uploader.deviceId);
      if (stored + input.bytes.byteLength > limit) {
        throw new ValidationError(
          `This device may keep up to ${formatMegabytes(limit)} of uploads without write access. ` +
            "Give it write access in Settings, or attach the file on the host.",
        );
      }
      return this.write(input, uploader.deviceId);
    });
    this.limitedUploads = saved.catch(() => undefined);
    return saved;
  }

  private async write(
    input: { name: string; mimeType: string; bytes: Uint8Array },
    deviceId: string | undefined,
  ): Promise<Attachment> {
    if (input.bytes.byteLength > this.maxBytes) {
      throw new ValidationError(
        `Attachment size ${input.bytes.byteLength} exceeds maximum of ${this.maxBytes} bytes`,
      );
    }

    const id = this.newId();
    if (!SAFE_ATTACHMENT_ID.test(id)) {
      throw new ValidationError("Generated attachment id is invalid");
    }

    const name = sanitizeFilename(input.name);
    const mime = normalizeMimeType(input.mimeType);
    const blobPath = this.resolveWithinDir(id);
    const metaPath = this.resolveWithinDir(`${id}.meta.json`);

    await mkdir(this.dir, { recursive: true });
    // First, so that a file on disk always says which device it counts for.
    await writeFile(metaPath, JSON.stringify({ name, mimeType: mime, deviceId }), "utf8");
    await writeFile(blobPath, input.bytes);

    return AttachmentSchema.parse({
      id,
      kind: mime.toLowerCase().startsWith("image/") ? "image" : "file",
      name,
      mime,
      path: blobPath,
      bytes: input.bytes.byteLength,
    });
  }

  async read(id: string): Promise<StoredAttachment | null> {
    if (!SAFE_ATTACHMENT_ID.test(id)) return null;

    const [meta, bytes] = await Promise.all([
      this.readMeta(id),
      orNullWhenMissing(readFile(this.resolveWithinDir(id))),
    ]);
    if (meta === null || bytes === null) return null;
    return {
      name: meta.name,
      mimeType: meta.mimeType,
      bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    };
  }

  private async readMeta(id: string): Promise<z.infer<typeof AttachmentMetaSchema> | null> {
    const raw = await orNullWhenMissing(readFile(this.resolveWithinDir(`${id}.meta.json`), "utf8"));
    if (raw === null) return null;
    try {
      return AttachmentMetaSchema.safeParse(JSON.parse(raw)).data ?? null;
    } catch {
      return null;
    }
  }

  holds(path: string): boolean {
    const rel = relative(this.dir, resolve(path));
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  }

  list(): StoredUpload[] {
    const uploads = new Map<string, StoredUpload>();
    for (const file of readDirectory(this.dir)) {
      const id = OWN_FILE.exec(file)?.[1];
      if (id === undefined) continue;
      const stats = statSync(this.resolveWithinDir(file), { throwIfNoEntry: false });
      if (stats === undefined) continue;
      const known = uploads.get(id) ?? { id, bytes: 0, uploadedAtMs: 0 };
      uploads.set(id, {
        id,
        bytes: known.bytes + stats.size,
        uploadedAtMs: Math.max(known.uploadedAtMs, stats.mtimeMs),
      });
    }
    return [...uploads.values()];
  }

  remove(id: string): void {
    if (OWN_FILE.exec(id)?.[1] !== id) return;
    rmSync(this.resolveWithinDir(id), { force: true });
    rmSync(this.resolveWithinDir(`${id}.meta.json`), { force: true });
  }

  /** The bytes this device's uploads take now; what was deleted no longer counts. */
  private async bytesFrom(deviceId: string): Promise<number> {
    let total = 0;
    for (const { id, bytes } of this.list()) {
      const meta = await this.readMeta(id);
      if (meta?.deviceId === deviceId) total += bytes;
    }
    return total;
  }

  private resolveWithinDir(filename: string): string {
    const target = resolve(this.dir, filename);
    const rel = relative(this.dir, target);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      throw new ValidationError("Invalid attachment path");
    }
    return target;
  }
}

function sanitizeFilename(raw: string): string {
  const base = basename(raw.replaceAll("\\", "/"))
    .replace(/[^\x20-\x7e\u00a0-\uffff]/g, "")
    .trim();
  if (base.length === 0 || base === "." || base === "..") return "attachment";
  return base.slice(0, MAX_FILENAME_LENGTH);
}

function normalizeMimeType(raw: string): string {
  const mediaType = (raw.split(";")[0] ?? "").trim();
  return mediaType.length > 0 ? mediaType : "application/octet-stream";
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function readDirectory(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (error) {
    if (isNotFoundFsError(error)) return [];
    throw error;
  }
}

async function orNullWhenMissing<T>(reading: Promise<T>): Promise<T | null> {
  try {
    return await reading;
  } catch (error) {
    if (isNotFoundFsError(error)) return null;
    throw error;
  }
}

function isNotFoundFsError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}
