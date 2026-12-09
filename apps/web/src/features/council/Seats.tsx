import type { Council, ProviderEntry } from "@chorus/core";
import type { CSSProperties } from "react";

import { modelLabel, seatChip, seatHeading, visibleSeats } from "./councilView";
import { Chip, UrielMark, Voice } from "./parts";

const MAX_CELLS_PER_ROW = 6;

/** One card, a cell per seat, each with the live status of that seat. */
export function Seats({
  council,
  providers,
}: {
  council: Council;
  providers: readonly ProviderEntry[];
}) {
  const seats = visibleSeats(council);
  const columns = Math.min(seats.length, MAX_CELLS_PER_ROW);
  return (
    <section
      className="council-card council-seats"
      aria-label="Seats"
      style={{ "--council-seat-columns": columns } as CSSProperties}
    >
      {seats.map((seat, index) => {
        const chip = seatChip(council, seat);
        return (
          <div className="council-seat" key={seat.seatId} data-row-start={index % columns === 0}>
            <div className="council-seat__top">
              <Voice profileId={seat.model.profileId} providers={providers} size={32} />
              {seatHeading(seat)}
              {seat.status === "working" && <UrielMark size={16} />}
            </div>
            <div className="council-seat__name" title={modelLabel(seat.model, providers)}>
              {modelLabel(seat.model, providers)}
            </div>
            <Chip tone={chip.tone}>{chip.text}</Chip>
            {seat.status === "absent" && seat.absentReason !== null && (
              <div className="council-seat__note" title={seat.absentReason}>
                {seat.absentReason}
              </div>
            )}
            {seat.lens !== null && seat.lens !== "" && (
              <div className="council-seat__note" title={seat.lens}>
                {seat.lens}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
