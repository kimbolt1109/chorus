import { IconButton } from "@/ui/controls/IconButton";
import { Icon, type IconName } from "@/ui/icons/Icon";

import { referenceLabel, type ComposerReference } from "./composerDraftBus";

const ICONS: Record<ComposerReference["kind"], IconName> = {
  diff_comment: "git-commit",
  file_comment: "file",
  preview_annotation: "smartphone",
};

/** Removable review chips above a thread's textarea; each one is sent as quoted Markdown. */
export function ComposerReferences({
  references,
  onRemove,
}: {
  references: readonly ComposerReference[];
  onRemove(id: string): void;
}) {
  if (references.length === 0) return null;
  return (
    <div className="composer__attachments" aria-label="Review references">
      {references.map((reference) => {
        const label = referenceLabel(reference);
        return (
          <div className="attachment-chip reference-chip" key={reference.id}>
            <Icon name={ICONS[reference.kind]} size="sm" />
            <span className="attachment-chip__name truncate" title={label}>
              {label}
            </span>
            <IconButton
              icon="x"
              label={`Remove reference ${label}`}
              className="attachment-chip__remove"
              onClick={() => onRemove(reference.id)}
            />
          </div>
        );
      })}
    </div>
  );
}
