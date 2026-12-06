const TOKEN_KEY = "chorus.sessionToken";

export function readSessionToken(): string {
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  if (token !== null) {
    // Remove launcher credentials even when storage is unavailable.
    history.replaceState(history.state, "", location.pathname + location.search);
  }
  try {
    if (token !== null) {
      sessionStorage.setItem(TOKEN_KEY, token);
      return token;
    }
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return token ?? "";
  }
}
