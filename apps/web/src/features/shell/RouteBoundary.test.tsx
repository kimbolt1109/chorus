import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { lazy } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { RouteBoundary } from "./RouteBoundary";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows a labelled skeleton while the route chunk loads, then the view", async () => {
  let release: (view: { default: () => React.JSX.Element }) => void = () => {};
  const Slow = lazy(
    () =>
      new Promise<{ default: () => React.JSX.Element }>((resolve) => {
        release = resolve;
      }),
  );
  render(
    <RouteBoundary label="Loading usage">
      <Slow />
    </RouteBoundary>,
  );
  expect(screen.getByLabelText("Loading usage").getAttribute("aria-busy")).toBe("true");

  release({ default: () => <h1>Usage</h1> });
  expect(await screen.findByRole("heading", { name: "Usage" })).toBeTruthy();
  expect(screen.queryByLabelText("Loading usage")).toBeNull();
});

it("explains a chunk that cannot load and reloads the app from its button", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.fn();
  vi.spyOn(location, "reload").mockImplementation(reload);
  const Broken = lazy(() =>
    Promise.reject(new Error("Failed to fetch dynamically imported module")),
  );
  render(
    <RouteBoundary label="Loading settings">
      <Broken />
    </RouteBoundary>,
  );

  expect(await screen.findByRole("heading", { name: "This page did not load" })).toBeTruthy();
  expect(screen.getByText("Check your connection, then reload Uriel.")).toBeTruthy();
  expect(screen.queryByLabelText("Loading settings")).toBeNull();

  await userEvent.setup().click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalledTimes(1);
});
