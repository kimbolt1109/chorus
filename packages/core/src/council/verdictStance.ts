import { lastFencedBlock } from "./fencedBlocks.js";

export type VerdictStance = "pass" | "fail" | "unclear";

const anyCase = (...parts: string[]) => new RegExp(parts.join(""), "i");

/** A key without quotes counts only where a field can stand: prose also says "mark passed: true". */
const passedField = (value: string) =>
  new RegExp(
    `(?:^[ \\t]*|[{,]\\s*)["'\`]?passed["'\`]?\\s*[:=]\\s*["'\`]?${value}\\b|["']passed["']\\s*:\\s*["']?${value}\\b`,
    "im",
  );
const FIELD_TRUE = passedField("true");
const FIELD_FALSE = passedField("(?:false|no)");

/** Takes the place of every round but the judged one, so that no pattern below can match it. */
const OTHER = "<other>";
const EARLIER =
  /\b(?:the\s+)?(?:previous|earlier|prior|last|preceding)\s+(?:round|verdict|attempt|answers?)\b/gi;
const ORDINALS = ["first", "second", "third", "fourth", "fifth"];

const NOT = "(?:cannot|never|not|can't|won't|(?:is|was|has|do|does|did|could|should|must)n't)";
const FAIL = "fail(?:s|ed|ing)?\\b(?!\\s*-?\\s*(?:over|safe|open|fast|back)\\b)";
const NO_PASS = `${NOT}\\s+(?:(?:yet|be|an?)\\s+)*(?:pass(?:es|ed|ing)?|approved|accepted)\\b`;
const FAILED = `(?:${FAIL}|${NO_PASS})`;
const PASSED = "pass(?:es|ed)?\\b(?!\\s*[:=])";

const LINK =
  "(?:[\\s:=-]|\\b(?:is|was|has|does|did|will|should|can|must|be|an?|now|still|again|also|clearly|therefore)\\b)*";
const ROUND = "\\bround(?:\\s*#?\\d+)?(?!\\w)";
const VERDICT = "\\b(?:verdict|verification)\\b";
/** These words also describe one check or answer, so they count only as "Status: ..." does. */
const OUTCOME =
  "^\\W*(?:(?:so|the|my|this|final|overall|verification|round(?:\\s+\\d+)?)\\s+)*(?:result|status|outcome|overall)\\b(?=\\s*[:=-]|\\s+(?:is|was)\\b)";
const ALL_ANSWERS =
  "\\b(?:the|these|both|all|any)\\s+(?:(?:of|the|these|two|three|candidate)\\s+)*answers";
const VERIFIER =
  "(?:^\\W*|\\b(?:I|we|must|to)\\b(?:'\\w+)?(?:\\s+(?!not\\b|never\\b|cannot\\b|would\\b|could\\b|might\\b|\\w+n't)\\w+){0,3}?\\s+)";

const FAILS = [
  anyCase(ROUND, LINK, FAILED),
  anyCase(VERDICT, LINK, FAILED),
  anyCase(OUTCOME, LINK, FAILED),
  anyCase(
    VERIFIER,
    `(?:fail|failing|reject|rejecting|${NOT}\\s+(?:pass|passing|accept|approve))\\s+`,
    `(?:(?:this|the)\\s+(?:round|verdict)|round\\s+\\d+|${ALL_ANSWERS}(?!\\s+(?:from|by|of)\\b))\\b`,
  ),
  anyCase(
    "\\b(?:neither|no|none|not\\s+one)\\s+(?:(?:of|the|these|two|three|candidate)\\s+)*answers?\\s+",
    "(?:pass(?:es)?|meets?)\\b",
  ),
  anyCase(
    `${ALL_ANSWERS}\\s+(?:(?:all|both|still|do|did|have|are)\\s+)*${FAILED}`,
    "(?=\\s*(?:$|[,:(-]|because\\b|(?:(?:this|the|every|all|any)\\s+)?(?:\\w+\\s+)?(?:round|verification|checks?)\\b))",
  ),
  /\b(?:this|it)(?:'s|\s+is|\s+must\s+be|\s+remains)\s+(?:(?:still|clearly|therefore)\s+)*(?:a\s+fail\b(?!-)|not\s+a\s+pass\b)(?!\s+(?:for|on)\b)/i,
  /\b(?:this|it)\s+(?:isn't|cannot\s+be|can't\s+be)\s+a\s+pass\b(?!\s+(?:for|on)\b)/i,
  // "Failed: B, C" lists answers.
  anyCase(
    "^[\\s#>]*(?:fail(?:ed)?|not\\s+passed|not\\s+a\\s+pass)\\b(?=(?:\\s+yet)?\\s*(?:$|[,(:-]|because\\b))",
    "(?!\\s*[:-]\\s*(?:none|nothing|no|\\d|[a-z](?:\\s*,|\\s+and\\b|\\s*$)))",
  ),
  /\bpassed\s*[:=]\s*false\b/i,
];
const PASSES = [
  anyCase(ROUND, LINK, PASSED),
  anyCase(VERDICT, "(?=\\s*[:=-]|\\s+(?:is|was)\\b)", LINK, PASSED),
  anyCase(OUTCOME, LINK, PASSED),
  /\b(?:this|it)(?:'s|\s+is)\s+(?:(?:now|clearly|therefore)\s+)*a\s+pass\b(?!\s+(?:for|on)\b)/i,
  /\bI\s+pass\s+(?:this|the)\s+round\b/i,
];

const CONCLUSION = /\b(?:so|therefore|thus|hence)\b/i;
const CONDITION_BEFORE = /\b(?:if|unless|whether)\b|\b(?:would|could|might)\b[^,:]*$/i;
const CONDITION_AFTER = /^\s*(?:only\s+)?(?:if|unless|when|whenever)\b/i;
const ABOUT_ONE_ANSWER = /^\s*(?:for|on|by)\s+(?:[Aa]nswers?\s+)?[A-Z]\b/;
const DENIED =
  /(?:\b(?:not|never|cannot|nothing|none|neither|no\s+reason)|n't)(?:\s+(?:think|believe|say|see|find|claim|want|to|that|how|why|in|of|the|this|it|is|be))*\s*$/i;

/**
 * Which way a verifier's reply goes when its block cannot be used, from its `passed` field and its
 * own words. A field of false stands whatever the words say. "unclear" when nothing is said or the
 * rest contradicts itself: a verdict is not guessed. `round` is the one judged; what a reply says of
 * another round is history.
 */
export function readVerdictStance(
  text: string,
  tags: readonly string[],
  round?: number,
): VerdictStance {
  const block = lastFencedBlock(text, tags);
  const body = block?.body ?? text;
  const prose = block === null ? text : text.slice(0, block.start) + text.slice(block.end);
  const sentences = plainWords(prose)
    .split(/[.!?;\n]+/)
    .map((sentence) => hideOtherRounds(sentence, round));
  const fieldFails = FIELD_FALSE.test(body);
  const fieldPasses = FIELD_TRUE.test(body);
  if (fieldFails) return fieldPasses ? "unclear" : "fail";
  const wordsFail = sentences.some((sentence) => states(sentence, FAILS));
  if (fieldPasses) return wordsFail ? "unclear" : "pass";
  const wordsPass = sentences.some((sentence) => states(sentence, PASSES));
  if (wordsFail === wordsPass) return "unclear";
  return wordsFail ? "fail" : "pass";
}

/** Without quotes, backticks and emphasis; a bullet stays, so that a list item is not a statement. */
function plainWords(text: string): string {
  return text.replace(/[\u2018\u2019]/g, "'").replace(/["`]|[*_]+(?=\S)|(?<=\S)[*_]+/g, "");
}

function hideOtherRounds(sentence: string, round: number | undefined): string {
  const hidden = sentence.replace(EARLIER, OTHER);
  if (round === undefined) return hidden;
  return hidden
    .replace(/\brounds?\s*#?(\d+)\b/gi, (named, number) =>
      Number(number) === round ? named : OTHER,
    )
    .replace(/\b(?:the\s+)?(\w+)\s+round\b/gi, (named, word) => {
      const ordinal = ORDINALS.indexOf(String(word).toLowerCase()) + 1;
      return ordinal === 0 || ordinal === round ? named : OTHER;
    });
}

/** Whether the sentence says so outright: not as a rule, not denied, and not about another round. */
function states(sentence: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => {
    const match = pattern.exec(sentence);
    if (match === null) return false;
    const before = sentence.slice(0, match.index);
    const after = sentence.slice(match.index + match[0].length);
    const isAboutOther =
      !/\bround\b/i.test(match[0]) &&
      (before.includes(OTHER) || new RegExp(`\\b(?:in|for|of|during)\\s+${OTHER}`).test(after));
    const premise = before.split(CONCLUSION).at(-1) ?? "";
    return !(
      isAboutOther ||
      ABOUT_ONE_ANSWER.test(after) ||
      CONDITION_BEFORE.test(premise) ||
      CONDITION_AFTER.test(after) ||
      DENIED.test(before)
    );
  });
}
