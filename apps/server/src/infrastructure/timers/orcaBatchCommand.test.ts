import { describe, expect, it } from "vitest";

import { orcaBatchArguments } from "./orcaBatchCommand.js";

const FILE = "C:\\Program Files\\orca\\orca.cmd";

describe("orcaBatchArguments", () => {
  it("quotes the file and every argument, so cmd.exe reads no command in them", () => {
    expect(orcaBatchArguments(FILE, ["--text", "a & b", "path\\"])).toEqual([
      "/d",
      "/v:off",
      "/s",
      "/c",
      `""${FILE}" "--text" "a & b" "path\\\\""`,
    ]);
  });

  it.each(['say "hi"', "%PATH%", "%PATH:~0,3%", "one\ntwo", "one\rtwo"])(
    "refuses %j, which quotes do not protect",
    (text) => {
      expect(() => orcaBatchArguments(FILE, ["--text", text])).toThrow(
        /^orca\.cmd cannot safely pass on text with double quotes/,
      );
    },
  );

  it("lets a single percent sign through", () => {
    expect(orcaBatchArguments(FILE, ["50% done"]).at(-1)).toContain('"50% done"');
  });
});
