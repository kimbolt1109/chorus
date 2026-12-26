/**
 * Whether two runs of one check failed for the same reason. A task is excused only for a failure the
 * commit it branched from already has, so every doubt here counts as "not the same".
 */

const ESCAPE = String.fromCharCode(27);
/** Colour and cursor codes. */
const ANSI = new RegExp(`${ESCAPE}\\[[0-?]*[ -/]*[@-~]`, "g");

const TIMESTAMP = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g;
const CLOCK = /\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?(?:\s?[AP]M\b)?/g;
const DURATION =
  /\b\d+(?:[.,]\d+)?\s?(?:(?:ms|µs|μs|ns|s|secs?|seconds?|mins?|minutes?)\b|m(?=\s?\d))/g;
const TIME = "<time>";
const REPEATED_TIME = /<time>(?: ?<time>)+/g;
/** A duration closing a line comes and goes with the speed of the machine. */
const TRAILING_TIME = / ?[([]?<time>[)\]]?$/;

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

/**
 * The text with each of these folders written as ".", whichever way its slashes lean, so that the
 * folder a check ran in does not make its output differ.
 */
export function withoutFolders(text: string, folders: readonly string[]): string {
  // Longest first, so a folder inside another is not left half written.
  return [...folders]
    .filter((folder) => folder !== "")
    .sort((a, b) => b.length - a.length)
    .reduce((current, folder) => {
      const pattern = folder
        .split(/[\\/]+/)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("[\\\\/]+");
      return current.replace(new RegExp(pattern, "gi"), ".");
    }, text);
}

/** The output as lines that differ only where the two runs really differ. */
function comparableLines(output: string, folders: readonly string[]): string[] {
  return withoutFolders(output.replace(ANSI, ""), folders)
    .replace(/\\+/g, "/")
    .split(/\r\n|\r|\n/)
    .map((line) =>
      line
        .replace(/\(node:\d+\)/g, "(node)")
        .replace(TIMESTAMP, TIME)
        .replace(CLOCK, TIME)
        .replace(DURATION, TIME)
        .replace(/\s+/g, " ")
        .trim()
        .replace(REPEATED_TIME, TIME)
        .replace(TRAILING_TIME, ""),
    )
    .filter((line) => line !== "");
}

function namesAFailure(line: string): boolean {
  const said = line.replace(PACKAGE_PREFIX, "");
  return NAMES_A_FAILURE.test(said) && !SAYS_NOTHING.some((pattern) => pattern.test(said));
}

/**
 * True when every line of `taskOutput` that names a failure is in `baseOutput` too, at least as
 * often. When no line names one, only the same output as a whole counts, and so it does when either
 * output is `cut`: what was lost may have named a new failure, and the counts that would show it are
 * not compared line by line.
 */
export function failsTheSameWay(
  taskOutput: string,
  baseOutput: string,
  folders: readonly string[],
  cut = false,
): boolean {
  const task = comparableLines(taskOutput, folders);
  const base = comparableLines(baseOutput, folders);
  const failures = task.filter(namesAFailure);
  if (cut || failures.length === 0) return task.join("\n") === base.join("\n");
  const unmatched = new Map<string, number>();
  for (const line of base) unmatched.set(line, (unmatched.get(line) ?? 0) + 1);
  return failures.every((line) => {
    const left = unmatched.get(line) ?? 0;
    unmatched.set(line, left - 1);
    return left > 0;
  });
}
