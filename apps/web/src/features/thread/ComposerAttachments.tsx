import { readSessionToken } from "@/lib/rpc/sessionToken";
import { IconButton } from "@/ui/controls/IconButton";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { formatBytes, uploadAttachment } from "./composerMenus";
import { updateDraftFiles, useDraftFiles, type DraftAttachment } from "./threadDrafts";

/** Drops previews the browser holds in memory, once their files leave the draft. */
export function releasePreviews(attachments: readonly DraftAttachment[]) {
  for (const { previewUrl } of attachments) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }
}

/** The files of a thread's draft. An upload ends in that draft even when the thread was left. */
export function useComposerAttachments(threadId: string) {
  const toast = useToast();
  const { attachments, uploading } = useDraftFiles(threadId);

  async function addFiles(files: readonly File[]) {
    if (files.length === 0) return;
    const token = readSessionToken();
    updateDraftFiles(threadId, (draft) => ({
      ...draft,
      uploading: draft.uploading + files.length,
    }));
    for (const file of files) {
      const added: DraftAttachment[] = [];
      try {
        const uploaded = await uploadAttachment(file, token);
        const previewUrl =
          uploaded.kind === "image" && typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(file)
            : undefined;
        added.push({ attachment: uploaded, previewUrl });
      } catch (error) {
        toast({
          kind: "danger",
          title: "Could not attach file",
          message: error instanceof Error ? error.message : file.name,
        });
      }
      updateDraftFiles(threadId, (draft) => ({
        attachments: [...draft.attachments, ...added],
        uploading: Math.max(0, draft.uploading - 1),
      }));
    }
  }

  function drop(isDropped: (entry: DraftAttachment) => boolean) {
    releasePreviews(attachments.filter(isDropped));
    updateDraftFiles(threadId, (draft) => ({
      ...draft,
      attachments: draft.attachments.filter((entry) => !isDropped(entry)),
    }));
  }

  return {
    attachments,
    uploading,
    addFiles,
    remove: (id: string) => drop((entry) => entry.attachment.id === id),
    clearAll: () => drop(() => true),
  };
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
