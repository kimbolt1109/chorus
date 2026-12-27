const CHOICES = [
  { canEdit: true, label: "Can edit" },
  { canEdit: false, label: "View only" },
] as const;

/** What a phone paired with the code may do. The server enforces it from the first call on. */
export function PhoneAccessChoice({
  canEdit,
  disabled,
  onChange,
}: {
  canEdit: boolean;
  disabled: boolean;
  onChange(canEdit: boolean): void;
}) {
  return (
    <div className="phone-access">
      <div className="seg" role="group" aria-label="What the phone may do">
        {CHOICES.map((choice) => (
          <button
            key={choice.label}
            type="button"
            aria-pressed={canEdit === choice.canEdit}
            disabled={disabled}
            onClick={() => {
              if (canEdit !== choice.canEdit) onChange(choice.canEdit);
            }}
          >
            {choice.label}
          </button>
        ))}
      </div>
      <div className="setting__help">
        {canEdit
          ? "The phone can edit files, run commands and approve what agents ask."
          : "The phone can read everything and message agents in Ask or Plan mode. It cannot approve, edit files or open a terminal."}
      </div>
    </div>
  );
}
