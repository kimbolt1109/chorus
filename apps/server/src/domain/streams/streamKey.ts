import type { StreamKey } from "@/domain/persistence/store.js";

export type ParsedStreamKey =
  | { kind: "shell" }
  | { kind: "automation" }
  | { kind: "preferences" }
  | { kind: "thread"; id: string }
  | { kind: "team"; id: string };

const THREAD_PREFIX = "thread:";
const TEAM_PREFIX = "team:";
const AUTOMATION_STREAM = "automation";
const PREFERENCES_STREAM = "preferences";

export function parseStreamKey(stream: StreamKey): ParsedStreamKey {
  if (stream === AUTOMATION_STREAM) return { kind: "automation" };
  if (stream === PREFERENCES_STREAM) return { kind: "preferences" };
  if (stream.startsWith(THREAD_PREFIX)) {
    return { kind: "thread", id: stream.slice(THREAD_PREFIX.length) };
  }
  if (stream.startsWith(TEAM_PREFIX)) {
    return { kind: "team", id: stream.slice(TEAM_PREFIX.length) };
  }
  return { kind: "shell" };
}
