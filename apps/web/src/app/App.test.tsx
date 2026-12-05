import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { App } from "./App";

it("renders the app shell landmark", () => {
  render(<App />);
  expect(screen.getByRole("main", { name: "Chorus" })).toBeTruthy();
});
