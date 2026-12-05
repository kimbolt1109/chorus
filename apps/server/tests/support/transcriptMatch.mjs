const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REST_KEY = "<rest>";

/**
 * Compares an expected transcript frame with the frame the adapter wrote.
 * Returns null when they match, otherwise a short description of the first difference.
 *
 * Placeholders in `expected`: "<any>" (any present value), "<string>", "<number>", "<uuid>",
 * and the object key "<rest>": true, which allows extra keys in the actual object at that level.
 * Everything else must be deeply equal.
 */
export function matchFrame(expected, actual) {
  return compare(expected, actual, "$");
}

function compare(expected, actual, path) {
  if (typeof expected === "string") return compareString(expected, actual, path);
  if (Array.isArray(expected)) return compareArray(expected, actual, path);
  if (isRecord(expected)) return compareObject(expected, actual, path);
  return expected === actual ? null : mismatch(path, describe(expected), actual);
}

function compareString(expected, actual, path) {
  if (expected === "<any>") return null;
  if (expected === "<string>") {
    return typeof actual === "string" ? null : mismatch(path, "a string", actual);
  }
  if (expected === "<number>") {
    return typeof actual === "number" ? null : mismatch(path, "a number", actual);
  }
  if (expected === "<uuid>") {
    return typeof actual === "string" && UUID_PATTERN.test(actual)
      ? null
      : mismatch(path, "a uuid", actual);
  }
  return expected === actual ? null : mismatch(path, describe(expected), actual);
}

function compareArray(expected, actual, path) {
  if (!Array.isArray(actual)) return mismatch(path, "an array", actual);
  if (expected.length !== actual.length) {
    return `${path}: expected ${expected.length} array items, got ${actual.length}`;
  }
  for (let index = 0; index < expected.length; index += 1) {
    const difference = compare(expected[index], actual[index], `${path}[${index}]`);
    if (difference !== null) return difference;
  }
  return null;
}

function compareObject(expected, actual, path) {
  if (!isRecord(actual)) return mismatch(path, "an object", actual);
  const allowsExtra = expected[REST_KEY] === true;
  for (const key of Object.keys(expected)) {
    if (key === REST_KEY) continue;
    if (!Object.hasOwn(actual, key)) return `${path}: missing key "${key}"`;
    const difference = compare(expected[key], actual[key], `${path}.${key}`);
    if (difference !== null) return difference;
  }
  if (allowsExtra) return null;
  for (const key of Object.keys(actual)) {
    if (!Object.hasOwn(expected, key)) return `${path}: unexpected key "${key}"`;
  }
  return null;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mismatch(path, expectedText, actual) {
  return `${path}: expected ${expectedText}, got ${describe(actual)}`;
}

function describe(value) {
  const text = JSON.stringify(value);
  const shown = text === undefined ? String(value) : text;
  return shown.length > 80 ? `${shown.slice(0, 77)}...` : shown;
}
