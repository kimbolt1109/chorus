import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";

import { AttachmentSchema, ValidationError, type Attachment } from "@chorus/core";
import { z } from "zod";

import type { AttachmentStorePort, StoredAttachment } from "@/domain/attachments/attachmentPort.js";

export const DEFAULT_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const SAFE_ATTACHMENT_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const MAX_FILENAME_LENGTH = 255;

const AttachmentMetaSchema = z.object({
  name: z.string().min(1),
  mimeType: z.string().min(1),
});

export interface FileAttachmentStoreOptions {
  dataDir: string;
  newId?: () => string;
  maxBytes?: number;
}

export class FileAttachmentStore implements AttachmentStorePort {
  private readonly dir: string;
  private readonly newId: () => string;
  private readonly maxBytes: number;

  constructor(options: FileAttachmentStoreOptions) {
    this.dir = resolve(options.dataDir, "attachments");
    this.newId = options.newId ?? (() => randomUUID());
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  }

  async save(input: { name: string; mimeType: string; bytes: Uint8Array }): Promise<Attachment> {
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
    await writeFile(blobPath, input.bytes);
    await writeFile(metaPath, JSON.stringify({ name, mimeType: mime }), "utf8");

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

    const blobPath = this.resolveWithinDir(id);
    const metaPath = this.resolveWithinDir(`${id}.meta.json`);

    let rawMeta: string;
    let rawBytes: Buffer;
    try {
      [rawMeta, rawBytes] = await Promise.all([readFile(metaPath, "utf8"), readFile(blobPath)]);
    } catch (error) {
      if (isNotFoundFsError(error)) return null;
      throw error;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMeta);
    } catch {
      return null;
    }

    const meta = AttachmentMetaSchema.safeParse(parsedJson);
    if (!meta.success) return null;

    return {
      name: meta.data.name,
      mimeType: meta.data.mimeType,
      bytes: new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength),
    };
  }

  holds(path: string): boolean {
    const rel = relative(this.dir, resolve(path));
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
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

function isNotFoundFsError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}
