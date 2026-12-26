import type { Attachment } from "@chorus/core";

export interface StoredAttachment {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

/** The paired device an upload came from. */
export interface Uploader {
  deviceId: string;
  /** The most this device may have stored in all; null for one that may change this computer. */
  maxTotalBytes: number | null;
}

export interface StoredUpload {
  id: string;
  bytes: number;
  uploadedAtMs: number;
}

export interface AttachmentStorePort {
  save(
    input: { name: string; mimeType: string; bytes: Uint8Array },
    uploader?: Uploader,
  ): Promise<Attachment>;
  read(id: string): Promise<StoredAttachment | null>;
  /** Whether `path` names a file in the upload folder. */
  holds(path: string): boolean;
}

/** The upload folder as the one who cleans it up sees it. */
export interface AttachmentFilesPort {
  list(): StoredUpload[];
  /** Synchronous, so nothing can start to use a file between the check and its removal. */
  remove(id: string): void;
}
