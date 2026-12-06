export type NavigationAction = "allow" | "open-external" | "block";

export const DESKTOP_NAVIGATE_CHANNEL = "chorus:navigate";

// eslint-disable-next-line no-control-regex -- intentionally rejects ASCII control chars in URLs
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

export function buildLaunchUrl(port: number, sessionToken: string): string {
  assertValidPort(port);
  if (sessionToken.trim().length === 0) {
    throw new Error("sessionToken must not be empty");
  }
  return `http://127.0.0.1:${port}/#token=${encodeURIComponent(sessionToken)}`;
}

export function buildRouteUrl(port: number, route: string, sessionToken?: string): string {
  assertValidPort(port);
  const origin = `http://127.0.0.1:${port}`;
  const trimmed = route.trim();
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (normalized.startsWith("//") || CONTROL_CHAR_PATTERN.test(normalized)) {
    throw new Error(`Invalid internal route "${route}"`);
  }
  const url = new URL(normalized, origin);
  if (url.origin !== origin || url.protocol !== "http:") {
    throw new Error(`Route "${route}" escaped internal origin`);
  }
  if (sessionToken !== undefined && sessionToken.trim().length > 0) {
    url.hash = `token=${encodeURIComponent(sessionToken)}`;
  }
  return url.href;
}

export function isInternalAppUrl(targetUrl: string, appOrigin: string): boolean {
  if (targetUrl.trim() !== targetUrl || CONTROL_CHAR_PATTERN.test(targetUrl)) {
    return false;
  }
  let parsedTarget: URL;
  let parsedOrigin: URL;
  try {
    parsedTarget = new URL(targetUrl);
    parsedOrigin = new URL(appOrigin);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    return false;
  }
  if (parsedOrigin.origin === "null") {
    return false;
  }
  if (parsedTarget.username.length > 0 || parsedTarget.password.length > 0) {
    return false;
  }
  return (
    parsedTarget.protocol === parsedOrigin.protocol && parsedTarget.origin === parsedOrigin.origin
  );
}

export function isSafeExternalUrl(targetUrl: string): boolean {
  if (targetUrl.length === 0 || targetUrl.trim() !== targetUrl) {
    return false;
  }
  if (CONTROL_CHAR_PATTERN.test(targetUrl)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  return parsed.hostname.length > 0;
}

export function decideNavigationAction(targetUrl: string, appOrigin: string): NavigationAction {
  if (isInternalAppUrl(targetUrl, appOrigin)) return "allow";
  if (isSafeExternalUrl(targetUrl)) return "open-external";
  return "block";
}

function assertValidPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Port must be an integer between 1 and 65535, got ${String(port)}`);
  }
}
