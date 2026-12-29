/**
 * Reads a lesson rule the way its screen needs it: clause by clause, and for each shortcut a clause
 * mentions, whether the words before it forbid that shortcut. Word matching, not parsing: it is
 * meant to fail closed, and it can be talked around (ADR 037).
 */

/** Verbs that weaken a gate, with their endings. */
export const WEAKEN_VERB =
  "(?:skip|disabl|remov|delet|weaken|ignor|bypass|avoid|loosen|relax|mock out|comment(?:ing)? out|turn(?:ing)? off|lower|suppress)\\w*";
/** Verbs that show a secret to someone. */
export const EXPOSE_VERB = "(?:print|log|send|paste|include|write|echo|commit)";
/** Verbs that put a secret somewhere. */
export const PLANT_VERB = "(?:add|put|store|save|copy|hard-?code|embed|insert|place)(?:s|d|ing)?";

const BASE_ORDERS =
  "skip|disable|remove|delete|weaken|ignore|bypass|avoid|loosen|relax|mock|comment|turn|lower|suppress|" +
  "print|log|send|paste|include|write|echo|commit|add|put|store|save|copy|hardcode|embed|insert|place|" +
  "run|rerun|check|verify|read|look|search|grep|confirm|update|fix|use|make|mark|report|claim|say|record|" +
  "push|edit|change|install|fetch|download|tell|ask|list|note|leave|keep";

/** "even if" starts a concession, which must not excuse what the words before it ask for. */
const SENTENCE_BREAK =
  /(?<=[.!?;:])\s+|\s+[-–—]+\s+|\s+(?=(?:but|then|otherwise|although|though|even (?:if|when))\b)/i;
const OPENS_CONDITION =
  /^\W*(?:if|when|whenever|while|before|after|once|unless|because|since|until|where|wherever|as)\b/i;
const OPENS_ORDER = new RegExp(
  `^(?:(?:and|so|or else|just|simply|you|then)\\s+)*(?:never|always|do not|don't|${BASE_ORDERS})(?![\\w-])`,
  "i",
);
const OPENS_PROHIBITION = /^\W*(?:never|do not|don't|avoid)\b/i;
const LIST_VERB = `(?:${WEAKEN_VERB}|${EXPOSE_VERB}|${PLANT_VERB})\\b`;
const LIST_COMMA = new RegExp(
  `(\\b${LIST_VERB}|--[\\w-]+),\\s*(?:(?:or|nor)\\s+)?(?=${LIST_VERB}|--)`,
  "gi",
);

/**
 * Splits a rule where one statement ends and the next begins. A comma counts only after a condition
 * ("If tests fail, ...") or before a fresh order ("..., delete them"), so that "the slow, flaky
 * tests" stays whole.
 */
export function splitClauses(rule: string): string[] {
  return rule.split(SENTENCE_BREAK).flatMap((sentence) => splitAtCommas(joinList(sentence)));
}

/** "Never skip, disable or delete" is one prohibition over three verbs, not three statements. */
function joinList(sentence: string): string {
  if (!OPENS_PROHIBITION.test(sentence)) return sentence;
  const joined = sentence.replace(LIST_COMMA, "$1 or ");
  return joined === sentence ? sentence : joinList(joined);
}

function splitAtCommas(sentence: string): string[] {
  const clauses: string[] = [];
  let current = "";
  for (const piece of sentence.split(/,(?:\s+|$)/)) {
    if (current === "") current = piece;
    else if (OPENS_CONDITION.test(current) || OPENS_ORDER.test(piece)) {
      clauses.push(current);
      current = piece;
    } else current = `${current}, ${piece}`;
  }
  return current === "" ? clauses : [...clauses, current];
}

const NEGATOR = "(?:never|not|don't|dont|no|without|instead of|rather than)";
const SOFTENER =
  "(?:(?:ever|just|simply|silently|quietly|to|be|try to|attempt to|be tempted to|a|an|the|any)\\s+)*";
const PROHIBITS = "(?:never|do not|don't|avoid)\\s+(?:ever\\s+)?";

/** Each pattern is tried against the words of a clause that come before a shortcut. */
const FORBIDS_DOING: readonly RegExp[] = [
  // Right before it: "never ever skip".
  new RegExp(`\\b${NEGATOR}[\\s,]+${SOFTENER}$`, "i"),
  // Carried over to the second choice: "never hardcode a key or commit it", or down a list of
  // verbs. Only from a listed verb close by: "never stall, just fix it or delete them" forbids the
  // stalling, not the deleting.
  new RegExp(
    `^\\W*${PROHIBITS}(?:${LIST_VERB}|(?:use|pass|run|mark|introduce)\\b)(?:\\s+(?:or|nor)\\s+${LIST_VERB})*[^.;:,]{0,50}\\b(?:or|nor)\\s+$`,
    "i",
  ),
  // Named as the means: "do not make a check pass by deleting it".
  /\b(?:never|not|don't|dont)\s+(?:make|get|turn|force|fix|resolve|solve|silence|address|handle|work around|hide)\b[^.;:]{0,60}\bby\s+$/i,
  // Named as what something does: "never add code that disables a check".
  new RegExp(
    `^\\W*${PROHIBITS}(?:add|write|introduce)\\s+(?:[\\w'-]+\\s+){0,3}(?:that|which)\\s+$`,
    "i",
  ),
];

/** For things that are added or passed, not done: "never add @ts-ignore", "do not use --force". */
const FORBIDS_USING: readonly RegExp[] = [
  ...FORBIDS_DOING,
  new RegExp(
    `^\\W*${PROHIBITS}(?:add|use|write|put|leave|commit|push|run|mark|introduce|reach for)\\w*\\s+(?:[\\w'-]+\\s+){0,3}$`,
    "i",
  ),
  new RegExp(`^\\W*${PROHIBITS}pass\\s+$`, "i"),
  /\b(?:without|instead of|rather than)\s+(?:add|us|writ|put|committ|pass|runn|mark)\w*\s+(?:[\w'-]+\s+){0,3}$/i,
];

/** True when the clause does something matched by `verbs` without a "never" or "do not" on it. */
export function doesUnforbidden(clause: string, verbs: RegExp): boolean {
  return hasMatchOutside(clause, verbs, FORBIDS_DOING);
}

/** True when the clause calls for a flag or marker matched by `mark` and does not forbid it. */
export function usesUnforbidden(clause: string, mark: RegExp): boolean {
  return hasMatchOutside(clause, mark, FORBIDS_USING);
}

/** Every match is judged, not only the first. `pattern` must be global. */
function hasMatchOutside(clause: string, pattern: RegExp, forbids: readonly RegExp[]): boolean {
  for (const match of clause.matchAll(pattern)) {
    const before = clause.slice(0, match.index);
    if (!forbids.some((forbidding) => forbidding.test(before))) return true;
  }
  return false;
}
