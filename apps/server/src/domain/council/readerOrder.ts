import { orderBySeed } from "@chorus/core";

/** Who is about to read the answers, and when. */
export interface CouncilReader {
  readonly councilId: string;
  readonly round: number;
  readonly seatId: string;
}

/**
 * The order one reader sees the voices in. If everyone read them in seat order, position would favour
 * the same voice every time. The seed comes from stored ids, so what a reader saw can be rebuilt.
 */
export function orderForReader<T extends { readonly label: string }>(
  records: readonly T[],
  reader: CouncilReader,
): T[] {
  const seed = `${reader.councilId}/${reader.round}/${reader.seatId}`;
  return orderBySeed(records, seed, (record) => record.label);
}
