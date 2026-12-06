import { afterEach, expect, it } from "vitest";

import { routeHref } from "./routes";

afterEach(() => {
  history.replaceState(null, "", "/");
});

it("propagates demo to internal paths while retaining their query and fragment", () => {
  history.replaceState(null, "", "/?demo");
  expect(routeHref("/settings?section=providers#accounts")).toBe(
    "/settings?section=providers&demo=#accounts",
  );
  expect(routeHref("/t/example?demo=preview")).toBe("/t/example?demo=preview");
});

it("does not propagate demo to another origin", () => {
  history.replaceState(null, "", "/?demo");
  expect(routeHref("https://example.test/settings#accounts")).toBe(
    "https://example.test/settings#accounts",
  );
});

it("leaves internal addresses untouched in a regular session", () => {
  expect(routeHref(location.origin + "/team/ship?sort=new#tasks")).toBe(
    "/team/ship?sort=new#tasks",
  );
});
