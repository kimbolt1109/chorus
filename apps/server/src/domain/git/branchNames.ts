export type BranchKind = "thread" | "team" | "task";

const MAX_BRANCH_LENGTH = 60;
const FALLBACK_SLUG = "work";

/**
 * `chorus/<kind>/<slug>-<suffix>`: lower-case, every run of characters outside [a-z0-9] becomes
 * one "-", at most 60 characters in total. The suffix keeps the name unique, so it is kept whole
 * and the slug gives way: the slug is cut to the room the suffix leaves, and an empty slug becomes
 * "work". Only a suffix too long to leave the slug 4 characters is cut, at 41 characters for
 * `thread` and 43 for `team` and `task`; a 36-character UUID always fits. The result always
 * passes `git check-ref-format --branch`.
 */
export function branchNameFor(kind: BranchKind, slug: string, suffix: string): string {
  const prefix = `chorus/${kind}/`;
  const longestSuffix = MAX_BRANCH_LENGTH - prefix.length - 1 - FALLBACK_SLUG.length;
  const cleanSuffix = clean(suffix, longestSuffix);
  const tail = cleanSuffix === "" ? "" : `-${cleanSuffix}`;
  const room = MAX_BRANCH_LENGTH - prefix.length - tail.length;
  const cleanSlug = clean(slug, room);
  return `${prefix}${cleanSlug === "" ? FALLBACK_SLUG : cleanSlug}${tail}`;
}

function clean(text: string, maxLength: number): string {
  return trimDashes(trimDashes(dashed(text)).slice(0, maxLength));
}

function dashed(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function trimDashes(text: string): string {
  return text.replace(/^-+|-+$/g, "");
}
