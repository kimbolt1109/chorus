import type { CouncilFormat, ProviderEntry } from "@chorus/core";
import { useId } from "react";

import { AddModelButton, ModelField } from "@/features/models/ModelField";
import { modelIssue, planModeToolIds } from "@/features/models/modelAvailability";
import { IconButton } from "@/ui/controls/IconButton";

import { MAX_VOICES, type CouncilSeats } from "./councilSeats";

/** Who sits on the council: its voices, the chair and, for Fugu, the verifier. */
export function CouncilSeatFields({
  seats,
  format,
  providers,
  onChange,
}: {
  seats: CouncilSeats;
  format: CouncilFormat;
  providers: readonly ProviderEntry[];
  onChange(seats: CouncilSeats): void;
}) {
  const ids = useId();
  const tools = planModeToolIds(providers);

  return (
    <>
      <div className="council-field" role="group" aria-labelledby={`${ids}-voices`}>
        <span className="council-field__label" id={`${ids}-voices`}>
          Voices
        </span>
        {seats.voices.map((voice, index) => (
          <div className="council-seat-row" key={index}>
            <ModelField
              label={`Voice ${index + 1}`}
              hideLabel
              value={voice}
              providers={providers}
              profileIds={tools}
              issue={modelIssue(voice, providers)}
              onChange={(ref) =>
                onChange({
                  ...seats,
                  voices: seats.voices.map((current, at) => (at === index ? ref : current)),
                })
              }
            />
            <IconButton
              label={`Remove voice ${index + 1}`}
              icon="x"
              onClick={() =>
                onChange({ ...seats, voices: seats.voices.filter((_, at) => at !== index) })
              }
            />
          </div>
        ))}
        <div className="council-field__row">
          {seats.voices.length < MAX_VOICES && (
            <AddModelButton
              label="Add voice"
              providers={providers}
              profileIds={tools}
              onAdd={(ref) => onChange({ ...seats, voices: [...seats.voices, ref] })}
            />
          )}
          <span className="council-field__hint">
            {format === "debate"
              ? "A debate uses the first two voices."
              : "Three voices are enough to choose between options. Add more to collect ideas."}
          </span>
        </div>
      </div>

      <ModelField
        label="Chair"
        value={seats.chair}
        providers={providers}
        profileIds={tools}
        help="Reads every answer and writes the decision."
        issue={seats.chair === null ? null : modelIssue(seats.chair, providers)}
        onChange={(chair) => onChange({ ...seats, chair })}
      />

      {format === "fugu" && (
        <ModelField
          label="Verifier"
          value={seats.verifier}
          providers={providers}
          profileIds={tools}
          help="Checks the combined answer; best on another tool than the chair."
          issue={seats.verifier === null ? null : modelIssue(seats.verifier, providers)}
          onChange={(verifier) => onChange({ ...seats, verifier })}
        />
      )}
    </>
  );
}
