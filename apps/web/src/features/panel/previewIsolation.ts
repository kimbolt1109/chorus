import type { LocalPreviewSession } from "@chorus/core";

const SANDBOX = "allow-scripts allow-forms allow-popups allow-modals";

function normalizedHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, "");
}

export function isLoopbackHost(hostname: string): boolean {
  const host = normalizedHost(hostname);
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function hostnameOfOrigin(origin: string): string | null {
  try {
    return new URL(origin).hostname;
  } catch {
    return null;
  }
}

/** The main-origin proxy URL for a session's first page. */
export function previewSource(session: LocalPreviewSession): string {
  const base = session.proxyBaseUrl.replace(/\/+$/, "");
  const path = session.initialPath.startsWith("/")
    ? session.initialPath
    : "/" + session.initialPath;
  return base + path;
}

/**
 * The dedicated preview origin is a different site unless the UI is open on the
 * very same loopback host, so its SameSite cookie would be dropped (and `localhost`
 * may resolve to `::1` while the listener binds only `127.0.0.1`). Only a page on
 * the preview origin's own hostname may use it.
 */
export function canUseIsolatedPreview(session: LocalPreviewSession, pageHostname: string): boolean {
  if (session.previewOrigin === undefined || session.grant === undefined) return false;
  const previewHost = hostnameOfOrigin(session.previewOrigin);
  if (previewHost === null || !isLoopbackHost(previewHost)) return false;
  return normalizedHost(previewHost) === normalizedHost(pageHostname);
}

/**
 * What the preview iframe loads. The isolated origin gets `allow-same-origin`
 * because it is its own site; the main-origin proxy never does, so a previewed
 * page cannot reach the app's storage or session token.
 */
export function previewFrame(
  session: LocalPreviewSession,
  pageHostname: string,
  firstLoad: boolean,
): { isolated: boolean; src: string; sandbox: string } {
  if (!canUseIsolatedPreview(session, pageHostname)) {
    return { isolated: false, src: previewSource(session), sandbox: SANDBOX };
  }
  const origin = (session.previewOrigin ?? "").replace(/\/+$/, "");
  const base = session.proxyBaseUrl.replace(/\/+$/, "");
  const src =
    firstLoad && session.grant !== undefined
      ? `${origin}${base}/_auth?grant=${encodeURIComponent(session.grant)}`
      : origin + previewSource(session);
  return { isolated: true, src, sandbox: `${SANDBOX} allow-same-origin` };
}
