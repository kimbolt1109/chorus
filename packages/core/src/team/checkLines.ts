/** What one line of a check's output says: a failure, a test that passed, or neither. */

const ESCAPE = String.fromCharCode(27);
/** Colour and cursor codes. */
const ANSI = new RegExp(`${ESCAPE}\\[[0-?]*[ -/]*[@-~]`, "g");

/** The text without colour and cursor codes. */
export function withoutColours(text: string): string {
  return text.replace(ANSI, "");
}

/** `pnpm -r` and friends put the package and script before every line. */
const PACKAGE_PREFIX = /^[\w@.-]+\/[\w@./-]* [\w:.-]+[:$] /;

/** The words and marks a line uses when it names something that went wrong. */
const NAMES_A_FAILURE =
  /error|fail|exception|assert|expected|received|cannot|can't|could ?n[o']t|unable to|not found|not recognized|not defined|not a function|no such|missing|unexpected|undefined reference|unresolved|panic|traceback|fatal|denied|refused|timed out|\bnot ok\b|!==| != |^E |^\d+\) |[✗✕✘×❌✖●]/i;

/** Lines that may hold those words and still do not say what is wrong. */
const SAYS_NOTHING: readonly RegExp[] = [
  // Tests that passed, whatever their names say.
  /^(?:[✓✔√]|ok\b|PASS\b|--- PASS\b)/,
  / (?:PASSED|ok)(?: \[ *\d+%\])?$/,
  // Where it happened rather than what: stack frames and quoted source.
  /^(?:at |❯ .*:\d+:\d+$|File ".*", line \d+|\d* ?\||>|\^)/,
  // Counts of passes and failures, which move when tests are added.
  /^(?:test files|test suites|tests|snapshots|errors|failures):? +\d/i,
  /^(?:=+ )?\d+ (?:failed|passed|errors?|skipped|warnings?|deselected|xfailed|xpassed|passing|failing|pending)\b/i,
  /\(\d+ tests?\b[^)]*\)/,
  /^(?:✖ )?\d+ problems?\b|^found \d+ errors?\b|^ran \d+ tests?\b|^vitest caught \d+/i,
  /^(?:⎯|ℹ |=+ .* =+$|# (?:tests|suites|pass|fail|cancelled|skipped|todo)\b|test result:|FAILED \((?:failures|errors)=)/,
  // What a package manager or make says about any command that failed.
  /ELIFECYCLE|ERR_PNPM_|^(?:FAIL|FAILED)$|^(?:npm (?:err!|error)|make\b.*\*\*\*|exit status \d|error: test failed|(?:error )?command failed with exit code)/i,
];

export function namesAFailure(line: string): boolean {
  const said = line.replace(PACKAGE_PREFIX, "");
  return NAMES_A_FAILURE.test(said) && !SAYS_NOTHING.some((pattern) => pattern.test(said));
}

const PASSED: readonly RegExp[] = [
  /^(?:[✓✔√]|ok\b|PASS\b|--- PASS\b|=== (?:RUN|PAUSE|CONT)\b)/,
  /(?: PASSED| \.\.\. ok)(?:\s*\[\s*\d+%\])?$/,
];

/** Whether a line only tells that one test passed or began. */
export function tellsOfAPass(line: string): boolean {
  const said = line.trim().replace(PACKAGE_PREFIX, "").trim();
  return PASSED.some((pattern) => pattern.test(said));
}
