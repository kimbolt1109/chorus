export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface LoggingOptions {
  level: LogLevel;
  sink?: (line: string) => void;
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE_KEY = /token|secret|password|authorization|cookie|api[_-]?key/i;
const REDACTED = "[redacted]";
const RESERVED_KEYS = new Set(["t", "level", "name", "msg"]);

function writeToStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

let activeLevel: LogLevel = "info";
let activeSink: (line: string) => void = writeToStderr;

export function configureLogging(options: LoggingOptions): void {
  activeLevel = options.level;
  activeSink = options.sink ?? writeToStderr;
}

export function getLogger(name: string): Logger {
  return {
    debug: (message, fields) => emit("debug", name, message, fields),
    info: (message, fields) => emit("info", name, message, fields),
    warn: (message, fields) => emit("warn", name, message, fields),
    error: (message, fields) => emit("error", name, message, fields),
  };
}

function emit(
  level: LogLevel,
  name: string,
  message: string,
  fields: Record<string, unknown> | undefined,
): void {
  if (LEVEL_RANK[level] < LEVEL_RANK[activeLevel]) return;
  const record: Record<string, unknown> = {
    t: new Date().toISOString(),
    level,
    name,
    msg: message,
  };
  if (fields !== undefined) {
    const safeFields = redact(fields, new WeakSet());
    if (isPlainRecord(safeFields)) {
      for (const [key, value] of Object.entries(safeFields)) {
        if (!RESERVED_KEYS.has(key)) record[key] = value;
      }
    }
  }
  activeSink(JSON.stringify(record));
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redact(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  try {
    if (value instanceof Error) {
      return { name: value.name, message: value.message };
    }
    if (hasToJson(value)) {
      return redact(callToJson(value), seen);
    }
    if (Array.isArray(value)) {
      return value.map((item) => redact(item, seen));
    }
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(item, seen);
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

function hasToJson(value: object): value is { toJSON: () => unknown } {
  return "toJSON" in value && typeof value.toJSON === "function";
}

function callToJson(value: { toJSON: () => unknown }): unknown {
  try {
    return value.toJSON();
  } catch {
    return "[unserializable]";
  }
}
