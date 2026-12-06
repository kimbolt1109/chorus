const SESSION_TOKEN_KEY = "chorus.sessionToken";
const DEVICE_TOKEN_KEY = "chorus.deviceToken";

export function readSessionToken(): string {
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  if (token !== null) {
    // Remove launcher credentials even when storage is unavailable.
    history.replaceState(history.state, "", location.pathname + location.search);
  }
  try {
    if (token !== null) {
      sessionStorage.setItem(SESSION_TOKEN_KEY, token);
      return token;
    }
    const session = sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (session) return session;
  } catch {
    if (token !== null) return token;
  }
  try {
    return localStorage.getItem(DEVICE_TOKEN_KEY) ?? "";
  } catch {
    return token ?? "";
  }
}

export function saveDeviceToken(token: string): void {
  try {
    localStorage.setItem(DEVICE_TOKEN_KEY, token);
  } catch {
    try {
      sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    } catch {
      // The connected client keeps its token in memory if storage is blocked.
    }
    return;
  }
  try {
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // The browser may disable session storage independently of local storage.
  }
}

export function clearStoredTokens(): void {
  try {
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // Ignore storage errors.
  }
  try {
    localStorage.removeItem(DEVICE_TOKEN_KEY);
  } catch {
    // Ignore storage errors.
  }
}
