import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";

import { Link } from "./Link";
import { navigate, parseRoute } from "./routes";
import { useRoute } from "./useRoute";

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
});

it.each([
  ["/", { name: "home" }],
  ["/t/a%2Fb", { name: "thread", threadId: "a/b" }],
  ["/team/run%201", { name: "team", runId: "run 1" }],
  ["/settings", { name: "settings" }],
  ["/settings/providers/", { name: "settings", section: "providers" }],
  ["/pair", { name: "pair" }],
  ["/dev/components", { name: "components" }],
  ["/t", { name: "notFound" }],
  ["/team/%E0%A4", { name: "notFound" }],
  ["/settings/a/b", { name: "notFound" }],
] as const)("parses %s into the matching route", (path, route) => {
  expect(parseRoute(path)).toEqual(route);
});

it("updates the route when users follow links, go back, or go forward", async () => {
  history.replaceState(null, "", "/?demo");
  function Router() {
    const route = useRoute();
    return (
      <>
        <p>{route.name}</p>
        <Link href="/t/example">Example thread</Link>
      </>
    );
  }
  render(<Router />);
  const link = screen.getByRole("link", { name: "Example thread" });
  expect(new URL(link.getAttribute("href") ?? "", location.href).searchParams.has("demo")).toBe(
    true,
  );
  await userEvent.click(link);
  expect(screen.getByText("thread")).toBeTruthy();
  act(() => navigate("/team/ship"));
  expect(screen.getByText("team")).toBeTruthy();
  act(() => history.back());
  await waitFor(() => expect(screen.getByText("thread")).toBeTruthy());
  act(() => history.forward());
  await waitFor(() => expect(screen.getByText("team")).toBeTruthy());
});

it("parses the optional ?code= query param on /pair", () => {
  expect(parseRoute("/pair", "?code=ABC123")).toEqual({ name: "pair", code: "ABC123" });
  expect(parseRoute("/pair", "")).toEqual({ name: "pair" });
  expect(parseRoute("/pair/extra", "")).toEqual({ name: "notFound" });
});
