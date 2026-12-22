import type { ModelRef } from "@chorus/core";

/** A short model label: the id's last segment, with the effort when it has one. */
export function shortModel(ref: ModelRef | null | undefined): string {
  if (ref === null || ref === undefined) return "—";
  const id = ref.model.split("/").pop() ?? ref.model;
  return ref.effort === undefined ? id : `${id} (${ref.effort})`;
}

/** "3m ago", "2h ago", or the date once it is older than a day. */
export function timeAgo(iso: string | null, now: number): string {
  if (iso === null) return "never";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(at).toISOString().slice(0, 10);
}

/** "in 12m" or the clock time, for something due later. */
export function timeUntil(iso: string | null, now: number): string {
  if (iso === null) return "not scheduled";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  const seconds = Math.round((at - now) / 1000);
  if (seconds <= 0) return "due now";
  if (seconds < 60) return `in ${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

/** A whole number with thousands separators, for token counts. */
export function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

/** A million-scale number as `1.2M`. */
export function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

/** `$12.34`, or `n/a` when nothing could be priced. */
export function usd(value: number | null): string {
  if (value === null) return "n/a";
  if (value <= 0) return "$0.00";
  if (value < 0.01) return "<$0.01";
  return `$${value.toFixed(2)}`;
}

/** The project's name for an id, or a short id. */
export function projectName(
  projects: readonly { id: string; name: string }[],
  id: string | null,
): string {
  if (id === null) return "no project";
  return projects.find((project) => project.id === id)?.name ?? id.slice(0, 8);
}
