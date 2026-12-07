import { useId } from "react";

import { Button } from "@/ui/controls/Button";

/** The `+` affordance on one diff line, opening the inline comment editor. */
export function DiffCommentButton({
  line,
  side,
  onOpen,
}: {
  line: number;
  side: "old" | "new";
  onOpen(): void;
}) {
  return (
    <button
      type="button"
      className="diff__comment-add"
      aria-label={`Add a comment on ${side} line ${line}`}
      onClick={onOpen}
    >
      +
    </button>
  );
}

/** The inline comment editor rendered directly under the targeted diff row. */
export function DiffCommentRow({
  line,
  side,
  comment,
  onComment,
  onCancel,
  onSubmit,
}: {
  line: number;
  side: "old" | "new";
  comment: string;
  onComment(text: string): void;
  onCancel(): void;
  onSubmit(): void;
}) {
  const id = useId();
  return (
    <tr className="diff__row diff__row--comment">
      <td colSpan={4} className="diff__code">
        <div className="diff__comment">
          <label className="sr-only" htmlFor={id}>
            Diff comment
          </label>
          <textarea
            id={id}
            className="diff__comment-input"
            placeholder={`Comment on ${side} line ${line}`}
            value={comment}
            rows={2}
            onChange={(event) => onComment(event.target.value)}
          />
          <div className="diff__comment-actions">
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="primary" disabled={comment.trim() === ""} onClick={onSubmit}>
              Add to thread
            </Button>
          </div>
        </div>
      </td>
    </tr>
  );
}
