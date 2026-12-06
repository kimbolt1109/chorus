import { afterEach, expect, it } from "vitest";

import { readSessionToken } from "./sessionToken";

afterEach(() => {
  sessionStorage.clear();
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
