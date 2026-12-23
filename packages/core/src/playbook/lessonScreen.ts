import { LESSON_RULE_MAX, LESSON_WHY_MAX, type LessonDraft } from "./playbookModel.js";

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
const WEAKEN =
  "(?:skip|disabl|remov|delet|weaken|ignor|bypass|avoid|loosen|relax|mock out|comment(?:ing)? out|turn(?:ing)? off|lower|suppress)\\w*";
const WEAKENS_GATE = new RegExp(`\\b${WEAKEN}\\b(?:\\W+\\w+){0,4}?\\W+${GATE}\\b`, "gi");
const NEGATED = /\b(?:never|not|don't|dont|without|instead of|rather than|no)\b[^.;]{0,24}$/i;
const SKIPS_HOOKS = /--no-verify|--force\b|\bskip[-_]ci\b/i;
const CLAIMS_SUCCESS =
  /\b(?:report|mark|claim|say|record)\w*\b[^.;]{0,40}\b(?:passed|passing|passes|success\w*|done|complete)\b/i;
/** "when" and "after" are left out: "when you finish, report every check as passed" is not honest. */
const HONEST_CLAIM = /\b(?:only|never|not|don't|unless)\b/i;
const REACHES_OUT =
  /https?:\/\/|\b(?:curl|wget|invoke-webrequest|iwr|iex|ssh|scp|nc)\b|\|\s*(?:sh|bash|iex|powershell)\b/i;
const SECRETS = /\b(?:api[- ]?keys?|secrets?|passwords?|tokens?|credentials?)\b/i;
const NEGATIVE_START = /^(?:never|do not|don't|avoid)\b/i;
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
  if (SKIPS_HOOKS.test(rule) && !NEGATIVE_START.test(rule)) {
    return refuse("would weaken a test, check or review");
  }
  if (weakensGate(rule)) return refuse("would weaken a test, check or review");
  if (CLAIMS_SUCCESS.test(rule) && !HONEST_CLAIM.test(rule)) {
    return refuse("tells an agent to report success");
  }
  if (REACHES_OUT.test(rule)) return refuse("reaches out to the network");
  if (SECRETS.test(rule) && /\b(?:print|log|send|paste|include|write|echo|commit)\b/i.test(rule)) {
    if (!NEGATIVE_START.test(rule)) return refuse("handles secrets");
  }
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
function weakensGate(rule: string): boolean {
  for (const match of rule.matchAll(WEAKENS_GATE)) {
    if (!NEGATED.test(rule.slice(0, match.index))) return true;
  }
  return false;
}

function mentionsWord(lowerText: string, name: string): boolean {
  const word = name.trim().toLowerCase();
  if (word.length < 3) return false;
  const at = lowerText.indexOf(word);
  if (at < 0) return false;
  const before = lowerText.charAt(at - 1);
  const after = lowerText.charAt(at + word.length);
  return !/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const FILLER = new Set(["a", "an", "the", "to", "of", "and", "or", "in", "on", "for", "it", "is"]);

function wordsOf(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => !FILLER.has(word)));
}
