export type BranchKind = "thread" | "team" | "task";

const MAX_BRANCH_LENGTH = 60;
const MAX_SUFFIX_LENGTH = 20;
const FALLBACK_SLUG = "work";

/**
 * `chorus/<kind>/<slug>-<suffix>`: lower-case, every run of characters outside [a-z0-9] becomes
 * one "-", at most 60 characters in total. The slug gives way first so the suffix, which keeps
 * the name unique, survives. The result always passes `git check-ref-format --branch`.
 */
export function branchNameFor(kind: BranchKind, slug: string, suffix: string): string {
  const prefix = `chorus/${kind}/`;
  const cleanSuffix = trimDashes(dashed(suffix).slice(0, MAX_SUFFIX_LENGTH));
  const tail = cleanSuffix === "" ? "" : `-${cleanSuffix}`;
  const room = MAX_BRANCH_LENGTH - prefix.length - tail.length;
  const cleanSlug = trimDashes(dashed(slug).slice(0, room));
  return `${prefix}${cleanSlug === "" ? FALLBACK_SLUG : cleanSlug}${tail}`;
}

function dashed(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function trimDashes(text: string): string {
  return text.replace(/^-+|-+$/g, "");
}
