import { isTailscaleHost } from "@chorus/core";

/** The pairing page with the code filled in, so scanning it pairs the phone in one step. */
export function pairingLink(url: string, code: string): string {
  const link = new URL(url);
  link.searchParams.set("code", code);
  return link.toString();
}

/** True for an address only this computer can open, never a phone. */
export function isLoopbackUrl(url: string): boolean {
  const host = parseUrl(url)?.hostname;
  if (host === undefined) return false;
  return host === "localhost" || host.startsWith("127.") || host === "[::1]" || host === "::1";
}

/** True for an address reached over Tailscale, which encrypts whatever passes over it. */
export function isTailscaleUrl(url: string): boolean {
  return isTailscaleHost(parseUrl(url)?.hostname ?? "");
}

/** True when the link crosses a network in the clear, so others on it can read the code. */
export function isReadableByOthers(url: string): boolean {
  return parseUrl(url)?.protocol === "http:" && !isLoopbackUrl(url) && !isTailscaleUrl(url);
}

function parseUrl(url: string): URL | null {
  return URL.canParse(url) ? new URL(url) : null;
}

/** The address a phone should open: the first one that is not this computer's own. */
export function phoneUrl(urls: readonly string[]): string | null {
  return urls.find((url) => !isLoopbackUrl(url)) ?? urls[0] ?? null;
}

/** How long a pairing code has left, as "Expires in 04:05"; empty for a time it cannot read. */
export function formatCountdown(expiresAt: string, now: number): string {
  const target = Date.parse(expiresAt);
  if (Number.isNaN(target)) return "";
  const remaining = Math.floor((target - now) / 1000);
  if (remaining <= 0) return "Expired";
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return `Expires in ${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
