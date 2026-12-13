import { cleanup, render, screen } from "@testing-library/react";
import { encode } from "uqr";
import { afterEach, describe, expect, it } from "vitest";

import { QrCode, qrPath } from "./QrCode";

afterEach(cleanup);

describe("QrCode", () => {
  it("draws every dark module of the code, inside a quiet border", () => {
    const link = "http://192.168.1.20:4317/pair?code=K7Q-4XM";
    const { data, size } = encode(link, { ecc: "M", border: 2 });
    const path = qrPath(data);
    const dark = data.flat().filter(Boolean).length;

    expect(path.match(/M/g)).toHaveLength(dark);
    expect(path.startsWith("M2 2h1v1h-1z")).toBe(true);
    expect(data[0]?.every((module) => !module)).toBe(true);
    expect(size).toBe(data.length);
  });

  it("renders as one labelled picture that changes with the link", () => {
    const { rerender } = render(<QrCode value="http://a.test/pair?code=AAA-AAA" label="Scan me" />);
    const first = screen.getByRole("img", { name: "Scan me" }).innerHTML;
    rerender(<QrCode value="http://a.test/pair?code=BBB-BBB" label="Scan me" />);
    expect(screen.getByRole("img", { name: "Scan me" }).innerHTML).not.toBe(first);
  });
});
