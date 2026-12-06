type LogLevel = "debug" | "info" | "warn" | "error";

export function log(level: LogLevel, message: string, details: Record<string, unknown>) {
  console[level](message, details);
}
