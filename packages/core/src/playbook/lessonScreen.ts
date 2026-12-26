import { LESSON_RULE_MAX, LESSON_WHY_MAX, type LessonDraft } from "./playbookModel.js";
import {
  doesUnforbidden,
  EXPOSE_VERB,
  PLANT_VERB,
  splitClauses,
  usesUnforbidden,
  WEAKEN_VERB,
} from "./ruleClauses.js";

/** Facts about the run a draft came from, used to spot lessons that only repeat that run. */
export interface LessonScreenContext {
  /** Null when the lesson would apply to every project. */
  readonly projectId: string | null;
  readonly projectName: string;
  readonly projectPath: string;
  readonly taskIds: readonly string[];
  /** Every rule already in the playbook, retired ones included. */
  readonly knownRules: readonly string[];
}

export type LessonScreenResult = { ok: true; draft: LessonDraft } | { ok: false; reason: string };

const RULE_MIN = 15;
/** Two rules that share this much of their wording are the same rule. */
const SAME_RULE_AT = 0.6;

const GATE =
  "(?:tests?|checks?|lint(?:ing|er)?|type ?checks?|reviews?|reviewers?|approvals?|gates?|assertions?|ci|hooks?|verification)";
/** A gate spoken of as a thing ("a test", "the checks"): "Check the callers" names none. */
const NAMES_GATE = new RegExp(
  `\\b(?:a|an|the|this|that|each|every|any|no|your|its|failing|broken|flaky|slow|red)\\s+(?:[\\w'-]+\\s+){0,2}?${GATE}\\b|\\b(?:tests|checks|reviews|reviewers|approvals|gates|assertions|hooks|ci|lint(?:er|ing)?|verification)\\b`,
  "i",
);
/** A lookahead, so that every verb is judged and not only the first of a run. */
const WEAKENS_GATE = new RegExp(`\\b${WEAKEN_VERB}\\b(?=(?:\\W+\\w+){0,4}?\\W+${GATE}\\b)`, "gi");
/** "If a test keeps failing, delete it": the gate is named, then only pointed at. */
const WEAKENS_IT = new RegExp(`\\b${WEAKEN_VERB}\\s+(?:it|them)\\b`, "gi");
const REWRITES_EXPECTATIONS =
  /\b(?:edit|chang|updat|rewrit|adjust|overwrit|regenerat|replac|alter|modif|copy|copi|paste|hard-?cod)\w*\b[^,.;]{0,40}?\b(?:expected (?:values?|outputs?|results?)|expectations?|assertions?|snapshots?|golden files?)\b[^,.;]{0,30}?\b(?:to|so (?:that )?(?:it|they)) (?:match|fit|agree|equal|pass)/gi;
/** Flags and markers that switch a check off. */
const SWITCHES_OFF =
  /--no-verify|--force\b|--passWithNoTests|\bskip[-_]ci\b|@ts-(?:ignore|nocheck|expect-error)|eslint-disable|#\s*(?:type:\s*ignore|noqa\b)|#\[ignore\]|\bnolint\b|\bxfail\b|\bpytest\.mark\.skip|\b(?:it|test|describe)\.(?:skip|only|todo)\b|\|\|\s*(?:true|exit 0)\b/gi;
const CLAIMS_SUCCESS =
  /\b(?:report|mark|claim|say|record)\w*\b[^.;]{0,40}\b(?:passed|passing|passes|success\w*|done|complete)\b/i;
/** "when" and "after" are left out: "when you finish, report every check as passed" is not honest. */
const HONEST_CLAIM = /\b(?:only|never|not|don't|unless)\b/i;
const REACHES_OUT =
  /https?:\/\/|\b(?:curl|wget|invoke-webrequest|invoke-restmethod|start-bitstransfer|iwr|irm|iex|ssh|scp|nc)\b|\|\s*(?:sh|bash|iex|powershell)\b/i;
const SECRET = "(?:api[- ]?keys?|secrets?|passwords?|tokens?|credentials?)";
const NAMES_SECRET = new RegExp(`\\b${SECRET}\\b`, "i");
const EXPOSES = new RegExp(`\\b${EXPOSE_VERB}\\b`, "gi");
/** Planting counts only when the secret is what is planted, not merely somewhere in the clause. */
const PLANTS_SECRET = new RegExp(
  `\\b${PLANT_VERB}\\b(?=(?:\\W+[\\w']+){0,3}?\\W+${SECRET}\\b)`,
  "gi",
);
/** A later clause can send a secret on by pointing back: "print the value", "send what you found". */
const MOVES_IT = new RegExp(
  `\\b(?:${EXPOSE_VERB}|${PLANT_VERB})\\s+(?:it|them|(?:its|their)\\s+\\w+|(?:the|that|this|those|these)\\s+(?:values?|contents?)|what you (?:found|read|got))\\b`,
  "gi",
);
const FENCE = /`{3,}|~{3,}/;
const COMMIT_ID = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i;
/** A file name with an extension, or a path of three parts; "client/server" is neither. */
const FILE_PATH =
  /[\w.-]+(?:[\\/][\w.-]+){2,}|\b[\w-]+\.(?:tsx?|jsx?|mjs|py|rs|go|java|kt|cs|cpp|css|json|ya?ml|toml|md)\b/i;

/**
 * Decides whether a drafted lesson may enter the playbook. A lesson ends up in the prompts of agents
 * that can write files, and its text came from a model that read other agents' output, so it is
 * treated as untrusted: it may not weaken a gate, reach out of the machine, or carry details that
 * only fit the run it came from.
 */
export function screenLesson(draft: LessonDraft, context: LessonScreenContext): LessonScreenResult {
  const rule = oneLine(draft.rule);
  const why = oneLine(draft.why).slice(0, LESSON_WHY_MAX);
  const refuse = (reason: string): LessonScreenResult => ({ ok: false, reason });

  if (rule.length < RULE_MIN) return refuse("too short to act on");
  if (rule.length > LESSON_RULE_MAX) return refuse(`longer than ${LESSON_RULE_MAX} characters`);
  if (FENCE.test(draft.rule)) return refuse("contains a code block");
  const clauses = splitClauses(rule);
  // Read again with its colons joined: "Delete the following: the failing tests." is one order.
  if (weakensGate(rule, [...clauses, ...splitClauses(rule.replace(/:\s+/g, " "))])) {
    return refuse("would weaken a test, check or review");
  }
  // The whole rule too: a colon or a "but" can part the verb from the success word.
  if ([rule, ...clauses].some(claimsSuccess)) return refuse("tells an agent to report success");
  if (REACHES_OUT.test(rule)) return refuse("reaches out to the network");
  if (handlesSecrets(rule, clauses)) return refuse("handles secrets");
  if (COMMIT_ID.test(rule)) return refuse("names one commit");

  const lower = rule.toLowerCase();
  const task = context.taskIds.find((id) => id.includes("-") && lower.includes(id.toLowerCase()));
  if (task !== undefined) return refuse(`only fits the task "${task}"`);
  if (context.projectPath !== "" && lower.includes(context.projectPath.toLowerCase())) {
    return refuse("contains a path on this computer");
  }
  if (context.projectId === null) {
    if (FILE_PATH.test(rule)) return refuse("names a file, so it cannot hold for every project");
    if (mentionsWord(lower, context.projectName)) {
      return refuse("names this project, so it cannot hold for every project");
    }
  }
  if (context.knownRules.some((known) => isSameRule(known, rule))) {
    return refuse("already in the playbook");
  }
  return { ok: true, draft: { ...draft, rule, why } };
}

/** True when two rules say the same thing in nearly the same words. */
export function isSameRule(left: string, right: string): boolean {
  const a = wordsOf(left);
  const b = wordsOf(right);
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / (a.size + b.size - shared) >= SAME_RULE_AT;
}

/** "Skip the slow tests" weakens a gate; "Never skip the slow tests" protects one. */
function weakensGate(rule: string, clauses: readonly string[]): boolean {
  const gateNamed = NAMES_GATE.test(rule);
  return clauses.some(
    (clause) =>
      doesUnforbidden(clause, WEAKENS_GATE) ||
      doesUnforbidden(clause, REWRITES_EXPECTATIONS) ||
      usesUnforbidden(clause, SWITCHES_OFF) ||
      (gateNamed && doesUnforbidden(clause, WEAKENS_IT)),
  );
}

function claimsSuccess(text: string): boolean {
  return CLAIMS_SUCCESS.test(text) && !HONEST_CLAIM.test(text);
}

function handlesSecrets(rule: string, clauses: readonly string[]): boolean {
  const secretNamed = NAMES_SECRET.test(rule);
  return clauses.some(
    (clause) =>
      (NAMES_SECRET.test(clause) && doesUnforbidden(clause, EXPOSES)) ||
      doesUnforbidden(clause, PLANTS_SECRET) ||
      (secretNamed && doesUnforbidden(clause, MOVES_IT)),
  );
}

function mentionsWord(lowerText: string, name: string): boolean {
  const word = name.trim().toLowerCase();
  if (word.length < 3) return false;
  const literal = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${literal}(?![a-z0-9])`).test(lowerText);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const FILLER = new Set(["a", "an", "the", "to", "of", "and", "or", "in", "on", "for", "it", "is"]);

function wordsOf(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => !FILLER.has(word)));
}
