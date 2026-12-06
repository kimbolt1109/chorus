import type { Attachment } from "@chorus/core";
import { useEffect, useRef, useState } from "react";

import { readSessionToken } from "@/lib/rpc/sessionToken";
import { IconButton } from "@/ui/controls/IconButton";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { formatBytes, uploadAttachment } from "./composerMenus";

export interface DraftAttachment {
  attachment: Attachment;
  previewUrl?: string;
}

export function useComposerAttachments() {
  const toast = useToast();
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const attachmentsRef = useRef<DraftAttachment[]>([]);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => {
    return () => {
      for (const item of attachmentsRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  async function addFiles(files: readonly File[]) {
    if (files.length === 0) return;
    const token = readSessionToken();
    setUploading((count) => count + files.length);
    for (const file of files) {
      try {
        const uploaded = await uploadAttachment(file, token);
        const previewUrl =
          uploaded.kind === "image" && typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(file)
            : undefined;
        setAttachments((current) => [...current, { attachment: uploaded, previewUrl }]);
      } catch (error) {
        toast({
          kind: "danger",
          title: "Could not attach file",
          message: error instanceof Error ? error.message : file.name,
        });
      } finally {
        setUploading((count) => Math.max(0, count - 1));
      }
    }
  }

  function remove(id: string) {
    setAttachments((current) => {
      const target = current.find((entry) => entry.attachment.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return current.filter((entry) => entry.attachment.id !== id);
    });
  }

  function clearAll() {
    for (const item of attachmentsRef.current) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
    setAttachments([]);
  }

  return { attachments, setAttachments, uploading, addFiles, remove, clearAll };
}

export function AttachmentChips({
  attachments,
  onRemove,
}: {
  attachments: readonly DraftAttachment[];
  onRemove(id: string): void;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className="composer__attachments" aria-label="Attached files">
      {attachments.map(({ attachment, previewUrl }) => (
        <div className="attachment-chip" key={attachment.id}>
          {previewUrl ? (
            <img className="attachment-chip__thumb" src={previewUrl} alt="" />
          ) : (
            <Icon name="file" size="sm" />
          )}
          <span className="attachment-chip__name truncate">{attachment.name}</span>
          <span className="attachment-chip__size num">{formatBytes(attachment.bytes)}</span>
          <IconButton
            icon="x"
            label={`Remove ${attachment.name}`}
            className="attachment-chip__remove"
            onClick={() => onRemove(attachment.id)}
          />
        </div>
      ))}
    </div>
  );
}
