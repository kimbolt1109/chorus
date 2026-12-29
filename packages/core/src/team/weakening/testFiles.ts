/** Which files a test runner looks in, judged by their names. */

const CODE_FILE =
  /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|kts|rb|cs|swift|php|scala|ex|exs|dart|c|cc|cpp)$/i;
const TEST_NAME = /(?:^|\/)test_[^/]*$|[._-](?:test|spec|tests|specs|cy)\.[^/.]+$/i;
const TEST_CLASS = /[^/](?:Test|Tests|Spec)\.(?:java|kt|cs|swift|scala|php)$/;
const TEST_FOLDER = /(?:^|\/)(?:tests?|__tests__|specs?)\//i;
const RUST_FILE = /\.rs$/i;

/** Named the way a runner finds tests, wherever it sits. */
function isNamedTest(path: string): boolean {
  return CODE_FILE.test(path) && (TEST_NAME.test(path) || TEST_CLASS.test(path));
}

export function isTestFile(path: string): boolean {
  return isNamedTest(path) || (CODE_FILE.test(path) && TEST_FOLDER.test(path));
}

/** Rust keeps tests beside the code, so any of its files may hold one. */
export function mayHoldTests(path: string): boolean {
  return isTestFile(path) || RUST_FILE.test(path);
}

/** Whether a test moved from `before` to `after` is no longer run. */
export function stopsRunning(before: string, after: string): boolean {
  return (isNamedTest(before) && !isNamedTest(after)) || (isTestFile(before) && !isTestFile(after));
}
