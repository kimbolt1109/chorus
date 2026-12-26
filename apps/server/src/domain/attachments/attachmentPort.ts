import type { Attachment } from "@chorus/core";

export interface StoredAttachment {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface AttachmentStorePort {
  save(input: { name: string; mimeType: string; bytes: Uint8Array }): Promise<Attachment>;
  read(id: string): Promise<StoredAttachment | null>;
  /** Whether `path` names a file in the upload folder. */
  holds(path: string): boolean;
}
