import type { ModelRef } from "../provider/models.js";
import { bindingWindows, providerIdentityOf, roomOf, type RoutingContext } from "./routing.js";
import type { RoutingTable } from "./teamModel.js";

const HOUR_MS = 3_600_000;
/** A reset that is closer counts as this far, or the last minutes would outweigh everything. */
const SHORTEST_HOURS = 0.25;

/**
 * Percent of quota an account has left for each hour until the reset, in the window with the least.
 * Null when that cannot be told for one of its windows.
 */
function pace(ref: ModelRef, ctx: RoutingContext): number | null {
  const paces = bindingWindows(ref, ctx).map(({ usedPercent, resetsAt }) => {
    const left = resetsAt === null ? NaN : Date.parse(resetsAt) - ctx.now;
    return left > 0 ? (100 - usedPercent) / Math.max(SHORTEST_HOURS, left / HOUR_MS) : null;
  });
  const known = paces.filter((value) => value !== null);
  return known.length === 0 || known.length < paces.length ? null : Math.min(...known);
}

function areTwins(a: ModelRef, b: ModelRef, ctx: RoutingContext): boolean {
  return (
    a.model === b.model &&
    a.effort === b.effort &&
    providerIdentityOf(a.profileId, ctx) === providerIdentityOf(b.profileId, ctx)
  );
}

/**
 * The same preferences, except that accounts which offer the same model change places: the one with
 * the most quota left for each hour until its reset comes first, as what is left then is lost. The
 * owner's order between different models stays, and all of it in a run without the reserve.
 */
export function spendEvenly(prefs: readonly ModelRef[], ctx: RoutingContext): ModelRef[] {
  if (ctx.usageReserve !== "auto") return [...prefs];
  const isOpen = (ref: ModelRef) => roomOf(ref, ctx)?.state === "open";
  const ordered = [...prefs];
  const isPlaced = new Set<number>();
  prefs.forEach((ref, index) => {
    if (isPlaced.has(index)) return;
    const places = prefs.flatMap((other, at) => (areTwins(ref, other, ctx) ? [at] : []));
    for (const place of places) isPlaced.add(place);
    if (places.length < 2) return;
    const twins = places.map((place) => prefs[place]!);
    const open = twins.filter(isOpen).map((twin) => ({ twin, pace: pace(twin, ctx) }));
    const isKnown = open.every((entry) => entry.pace !== null);
    if (isKnown) open.sort((a, b) => b.pace! - a.pace!);
    const inTurn = [...open.map(({ twin }) => twin), ...twins.filter((twin) => !isOpen(twin))];
    places.forEach((place, at) => {
      ordered[place] = inTurn[at]!;
    });
  });
  return ordered;
}

/** The routing table with every row ordered so. */
export function spendTableEvenly(table: RoutingTable, ctx: RoutingContext): RoutingTable {
  if (ctx.usageReserve !== "auto") return table;
  const even = (refs: ModelRef[]) => spendEvenly(refs, ctx);
  const { byKind } = table;
  return {
    easy: even(table.easy),
    medium: even(table.medium),
    hard: even(table.hard),
    hardest: even(table.hardest),
    reviewers: even(table.reviewers),
    judges: even(table.judges),
    ...(byKind === undefined
      ? {}
      : {
          byKind: Object.fromEntries(
            Object.entries(byKind).map(([kind, row]) => [
              kind,
              Object.fromEntries(
                Object.entries(row ?? {}).map(([difficulty, refs]) => [difficulty, even(refs)]),
              ),
            ]),
          ),
        }),
  };
}
