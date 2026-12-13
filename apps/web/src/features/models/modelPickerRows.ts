import {
  isFavoriteModel,
  isSameModel,
  rankRecentModels,
  type ModelUse,
  type ProviderProfile,
  type RecentModel,
} from "@chorus/core";

import { fuzzyMatch } from "./fuzzyMatch";
import { modelUseKey, type PickerModel } from "./modelPickerModel";

export type PickerRow =
  | {
      kind: "heading";
      key: string;
      label: string;
      count: number | undefined;
      profile: ProviderProfile | undefined;
    }
  | {
      kind: "model";
      key: string;
      item: PickerModel;
      showMark: boolean;
      sub: string;
      labelMatches: readonly number[];
      subMatches: readonly number[];
      favorite: boolean;
    }
  | {
      kind: "toggle";
      key: string;
      /** The key `flipped` holds when this row is toggled. */
      toggleKey: string;
      label: string;
      count: number;
      /** A group header opens and closes; "show unconnected" has no open state of its own. */
      expanded: boolean | null;
      reveal: boolean;
      connected: boolean;
    }
  | { kind: "note"; key: string; text: string }
  | { kind: "custom"; key: string; model: string }
  /** A tool that is turned off: choosing the row turns it on, and its models follow. */
  | { kind: "off"; key: string; label: string; profile: ProviderProfile };

export type NavigableRow = Extract<PickerRow, { kind: "model" | "toggle" | "custom" | "off" }>;

export function isNavigableRow(row: PickerRow): row is NavigableRow {
  return (
    row.kind === "model" || row.kind === "toggle" || row.kind === "custom" || row.kind === "off"
  );
}

export const ROW_CAP = 50;
export const RECENT_LIMIT = 5;
/** A vendor with more models than this starts closed, unless the current model is in it. */
export const GROUP_OPEN_LIMIT = 12;
function splitTerms(query: string): string[] {
  return query.trim().split(/\s+/).filter(Boolean);
}

/** Weights of the fields a model is searched in: its name first, the provider least. */
function searchFields(model: PickerModel): readonly (readonly [string, number])[] {
  return [
    [model.label, 1],
    [model.id, 0.9],
    [model.groupLabel ?? "", 0.6],
    [model.profile.label, 0.5],
  ];
}

/** Every term must match some field; the total is the sum of each term's best field. */
export function scoreModel(terms: readonly string[], model: PickerModel): number | null {
  if (terms.length === 0) return 0;
  const fields = searchFields(model);
  let total = 0;
  for (const term of terms) {
    let best = -Infinity;
    for (const [text, weight] of fields) {
      if (text === "") continue;
      const match = fuzzyMatch(term, text);
      if (match !== null && match.score * weight > best) best = match.score * weight;
    }
    if (best === -Infinity) return null;
    total += best;
  }
  return total;
}

function highlight(terms: readonly string[], text: string): number[] {
  if (text === "") return [];
  const positions = new Set<number>();
  for (const term of terms) {
    for (const position of fuzzyMatch(term, text)?.positions ?? []) positions.add(position);
  }
  return [...positions].sort((a, b) => a - b);
}

const FAVORITE_BOOST = 6;
const RECENT_BOOST = 3;

/** A small lift in a ranked search for what the owner stars and uses, never more than a character. */
export function usageBoosts(
  favorites: readonly ModelUse[],
  recents: readonly RecentModel[],
  nowMs: number,
): Map<string, number> {
  const boosts = new Map<string, number>();
  rankRecentModels(recents, nowMs)
    .slice(0, RECENT_LIMIT)
    .forEach((recent) => boosts.set(modelUseKey(recent), RECENT_BOOST));
  for (const favorite of favorites) {
    boosts.set(modelUseKey(favorite), (boosts.get(modelUseKey(favorite)) ?? 0) + FAVORITE_BOOST);
  }
  return boosts;
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

export interface PickerInput {
  models: readonly PickerModel[];
  favorites: readonly ModelUse[];
  recents: readonly RecentModel[];
  nowMs: number;
  /** The model in use now: its vendor starts open and it is marked in the list. */
  selected: ModelUse | null;
  query: string;
  /** Group keys and reveal keys the owner flipped from their default. */
  flipped: ReadonlySet<string>;
  /** Offer the typed text itself as a model id when nothing matches exactly. */
  allowCustom: boolean;
  rowCap?: number;
  /** Tools that are turned off: listed last, each with a way to turn it on. */
  offTools?: readonly ProviderProfile[];
  /** Tools that are on but still being checked, so their models are not listed yet. */
  checkingTools?: readonly ProviderProfile[];
}

/** What a model row says under its name, when no heading above it already says it. */
function contextLine(model: PickerModel): string {
  return [model.groupLabel, model.profile.label].filter(Boolean).join(" · ");
}

export function groupKey(profileId: string, groupId: string): string {
  return `group:${profileId}:${groupId}`;
}

function isSelectedModel(model: PickerModel, selected: ModelUse | null): boolean {
  return (
    selected !== null && isSameModel(selected, { profileId: model.profile.id, model: model.id })
  );
}

function modelRow(
  model: PickerModel,
  input: PickerInput,
  options: { showMark: boolean; sub: string; terms: readonly string[]; section: string },
): PickerRow {
  return {
    kind: "model",
    key: `${options.section}:${model.key}`,
    item: model,
    showMark: options.showMark,
    sub: options.sub,
    labelMatches: highlight(options.terms, model.label),
    subMatches: highlight(options.terms, options.sub),
    favorite: isFavoriteModel(input.favorites, { profileId: model.profile.id, model: model.id }),
  };
}

function pushCapped(
  rows: PickerRow[],
  models: readonly PickerModel[],
  cap: number,
  section: string,
  build: (model: PickerModel) => PickerRow,
): void {
  for (const model of models.slice(0, cap)) rows.push(build(model));
  if (models.length > cap) {
    rows.push({
      kind: "note",
      key: `${section}:more`,
      text: `${models.length - cap} more, keep typing`,
    });
  }
}

export function buildPickerRows(input: PickerInput): PickerRow[] {
  const terms = splitTerms(input.query);
  const rows = terms.length === 0 ? browseRows(input) : searchRows(input, terms);
  if (terms.length === 0) {
    for (const profile of input.checkingTools ?? []) {
      rows.push({
        kind: "note",
        key: `checking:${profile.id}`,
        text: `Checking ${profile.label} for its models…`,
      });
    }
  }
  const off = (input.offTools ?? []).filter((profile) =>
    terms.every((term) => fuzzyMatch(term, profile.label) !== null),
  );
  if (off.length > 0) {
    rows.push({
      kind: "heading",
      key: "off",
      label: "Turned off",
      count: undefined,
      profile: undefined,
    });
    for (const profile of off) {
      rows.push({ kind: "off", key: `off:${profile.id}`, label: profile.label, profile });
    }
  }
  return rows;
}

function searchRows(input: PickerInput, terms: readonly string[]): PickerRow[] {
  const cap = input.rowCap ?? ROW_CAP;
  const boosts = usageBoosts(input.favorites, input.recents, input.nowMs);
  const scored: { model: PickerModel; score: number; order: number }[] = [];
  input.models.forEach((model, order) => {
    const score = scoreModel(terms, model);
    if (score !== null) scored.push({ model, score: score + (boosts.get(model.key) ?? 0), order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  const connected = scored.filter(({ model }) => model.connected).map(({ model }) => model);
  const hidden = scored.filter(({ model }) => !model.connected).map(({ model }) => model);

  const rows: PickerRow[] = [];
  const build = (model: PickerModel): PickerRow =>
    modelRow(model, input, {
      showMark: true,
      sub: contextLine(model),
      terms,
      section: "search",
    });
  if (connected.length > 0) {
    rows.push({
      kind: "heading",
      key: "search",
      label: "Matches",
      count: connected.length,
      profile: undefined,
    });
    pushCapped(rows, connected, cap, "search", build);
  }
  if (hidden.length > 0) {
    const open = input.flipped.has("reveal:search");
    rows.push({
      kind: "toggle",
      key: "reveal:search",
      toggleKey: "reveal:search",
      label: revealLabel(hidden.length, open, "more"),
      count: hidden.length,
      expanded: null,
      reveal: open,
      connected: false,
    });
    if (open) pushCapped(rows, hidden, cap, "search-hidden", build);
  }
  const typed = input.query.trim();
  if (
    input.allowCustom &&
    typed !== "" &&
    !input.models.some((model) => model.id.toLowerCase() === typed.toLowerCase())
  ) {
    rows.push({ kind: "custom", key: "custom", model: typed });
  }
  return rows;
}

function revealLabel(count: number, open: boolean, noun: "models" | "more"): string {
  const what = noun === "models" ? `${count} ${count === 1 ? "model" : "models"}` : `${count} more`;
  return open
    ? `Hide ${what} from vendors you have not connected`
    : `Show ${what} from vendors you have not connected`;
}

function browseRows(input: PickerInput): PickerRow[] {
  const cap = input.rowCap ?? ROW_CAP;
  const byKey = new Map(input.models.map((model) => [model.key, model]));
  const rows: PickerRow[] = [];
  const context = (section: string) => (model: PickerModel) =>
    modelRow(model, input, { showMark: true, sub: contextLine(model), terms: [], section });

  const favorites = input.favorites
    .map((favorite) => byKey.get(modelUseKey(favorite)))
    .filter((model): model is PickerModel => model !== undefined);
  if (favorites.length > 0) {
    rows.push({
      kind: "heading",
      key: "favorites",
      label: "Favourites",
      count: undefined,
      profile: undefined,
    });
    pushCapped(rows, favorites, cap, "favorites", context("favorites"));
  }

  const favoriteKeys = new Set(favorites.map((model) => model.key));
  const recents = rankRecentModels(input.recents, input.nowMs)
    .map((recent) => byKey.get(modelUseKey(recent)))
    .filter((model): model is PickerModel => model !== undefined && !favoriteKeys.has(model.key))
    .slice(0, RECENT_LIMIT);
  if (recents.length > 0) {
    rows.push({
      kind: "heading",
      key: "recent",
      label: "Recent",
      count: undefined,
      profile: undefined,
    });
    pushCapped(rows, recents, cap, "recent", context("recent"));
  }

  const profiles = [...new Map(input.models.map((model) => [model.profile.id, model.profile]))];
  const showProviders = profiles.length > 1;
  if (input.models.length > 0) {
    rows.push({
      kind: "heading",
      key: "all",
      label: "All models",
      count: input.models.length,
      profile: undefined,
    });
  }
  for (const [profileId, profile] of profiles) {
    const own = input.models.filter((model) => model.profile.id === profileId);
    if (showProviders) {
      rows.push({
        kind: "heading",
        key: `provider:${profileId}`,
        label: profile.label,
        count: own.length,
        profile,
      });
    }
    pushProviderModels(rows, own, input, cap, showProviders);
  }
  return rows;
}

function pushProviderModels(
  rows: PickerRow[],
  own: readonly PickerModel[],
  input: PickerInput,
  cap: number,
  underProviderHeading: boolean,
): void {
  const plain = (section: string) => (model: PickerModel) =>
    modelRow(model, input, {
      showMark: !underProviderHeading,
      sub: model.id !== model.label && model.groupId === undefined ? model.id : "",
      terms: [],
      section,
    });
  const ungrouped = own.filter((model) => model.groupId === undefined);
  pushCapped(rows, ungrouped, cap, `all:${own[0]?.profile.id ?? ""}`, plain("all"));

  const groups = new Map<string, PickerModel[]>();
  for (const model of own) {
    if (model.groupId === undefined) continue;
    groups.set(model.groupId, [...(groups.get(model.groupId) ?? []), model]);
  }
  const profileId = own[0]?.profile.id ?? "";
  const connectedGroups = [...groups].filter(([, models]) => models[0]?.connected === true);
  const unconnectedGroups = [...groups].filter(([, models]) => models[0]?.connected === false);

  for (const [groupId, models] of connectedGroups)
    pushGroup(rows, profileId, groupId, models, input, cap);
  if (unconnectedGroups.length === 0) return;
  const hiddenCount = unconnectedGroups.reduce((sum, [, models]) => sum + models.length, 0);
  const revealKey = `reveal:${profileId}`;
  const open = input.flipped.has(revealKey);
  rows.push({
    kind: "toggle",
    key: revealKey,
    toggleKey: revealKey,
    label: revealLabel(hiddenCount, open, "models"),
    count: hiddenCount,
    expanded: null,
    reveal: open,
    connected: false,
  });
  if (open) {
    for (const [groupId, models] of unconnectedGroups)
      pushGroup(rows, profileId, groupId, models, input, cap);
  }
}

function pushGroup(
  rows: PickerRow[],
  profileId: string,
  groupId: string,
  models: readonly PickerModel[],
  input: PickerInput,
  cap: number,
): void {
  const key = groupKey(profileId, groupId);
  const defaultOpen =
    models.length <= GROUP_OPEN_LIMIT ||
    models.some((model) => isSelectedModel(model, input.selected));
  const expanded = input.flipped.has(key) ? !defaultOpen : defaultOpen;
  rows.push({
    kind: "toggle",
    key,
    toggleKey: key,
    label: models[0]?.groupLabel ?? groupId,
    count: models.length,
    expanded,
    reveal: false,
    connected: models[0]?.connected ?? true,
  });
  if (!expanded) return;
  pushCapped(rows, models, cap, key, (model) =>
    modelRow(model, input, { showMark: false, sub: "", terms: [], section: key }),
  );
}
