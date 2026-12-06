import { afterEach, expect, it } from "vitest";

import { clearStoredTokens, readSessionToken, saveDeviceToken } from "./sessionToken";

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  history.replaceState(null, "", "/");
});

it("extracts the launcher token once, clears the hash and retains the navigation state", () => {
  history.replaceState({ id: 5 }, "", "/t/example?demo#token=a%2Bb%20c");
  expect(readSessionToken()).toBe("a+b c");
  expect(location.hash).toBe("");
  expect(location.pathname + location.search).toBe("/t/example?demo");
  expect(history.state).toEqual({ id: 5 });
  expect(readSessionToken()).toBe("a+b c");
});

it("keeps a non-token fragment and returns an empty string without a saved session", () => {
  history.replaceState(null, "", "/settings#providers");
  expect(readSessionToken()).toBe("");
  expect(location.hash).toBe("#providers");
});

it("reads a persistent device token from localStorage when sessionStorage is empty", () => {
  saveDeviceToken("dev-token-123");
  expect(localStorage.getItem("chorus.deviceToken")).toBe("dev-token-123");
  expect(readSessionToken()).toBe("dev-token-123");
});

it("prefers a launcher hash or sessionStorage token over a stored device token", () => {
  saveDeviceToken("dev-token-123");
  history.replaceState(null, "", "/#token=launcher-456");
  expect(readSessionToken()).toBe("launcher-456");
  expect(readSessionToken()).toBe("launcher-456");
});

it("uses the freshly paired device on reload after a launcher session expires", () => {
  sessionStorage.setItem("chorus.sessionToken", "expired-launcher");
  saveDeviceToken("fresh-device");
  expect(readSessionToken()).toBe("fresh-device");
});

it("clears both sessionStorage and localStorage tokens on clearStoredTokens", () => {
  sessionStorage.setItem("chorus.sessionToken", "sess-1");
  saveDeviceToken("dev-2");
  clearStoredTokens();
  expect(readSessionToken()).toBe("");
  expect(localStorage.getItem("chorus.deviceToken")).toBeNull();
  expect(sessionStorage.getItem("chorus.sessionToken")).toBeNull();
});
