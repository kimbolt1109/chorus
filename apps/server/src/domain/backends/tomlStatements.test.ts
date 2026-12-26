import { describe, expect, it } from "vitest";

import { TomlSyntaxError, readTomlStatements, unquoteToml } from "./tomlStatements.js";

function outline(text: string): string[] {
  return readTomlStatements(text).map((statement) =>
    statement.kind === "header"
      ? `[${statement.path.join("|")}]`
      : `${statement.path.join("|")}=${text.slice(statement.valueStart, statement.valueEnd)}`,
  );
}

describe("readTomlStatements", () => {
  it("reads every kind of header", () => {
    expect(
      outline("[a]\n[[a.b]]\n [ c . 'x.y' . \"z\" ] # note\n[projects.'c:\\side projects']\n"),
    ).toEqual(["[a]", "[a|b]", "[c|x.y|z]", "[projects|c:\\side projects]"]);
  });

  it("reads bare, quoted and dotted keys, and leaves the comment out of the value", () => {
    expect(outline('a = 1 # one\n"b c" = \'#\'\nd.e = { f = "}" }\n  g=true')).toEqual([
      "a=1",
      "b c='#'",
      'd|e={ f = "}" }',
      "g=true",
    ]);
  });

  it("does not end a value inside a quoted text or a list", () => {
    const text = [
      'one = """',
      "[not a table]",
      'say \\""" and # this""""',
      "two = '''",
      "[[nor this]]\\'''",
      "three = [ # ] not yet",
      "  [1],",
      "  ['a'] ",
      "]",
      "[table]",
      "",
    ].join("\r\n");

    const statements = readTomlStatements(text);

    expect(statements.map((statement) => statement.path.join("."))).toEqual([
      "one",
      "two",
      "three",
      "table",
    ]);
    expect(statements.map((statement) => text.slice(statement.start, statement.end)).join("")).toBe(
      text,
    );
  });

  it("gives ranges that leave blank lines and comments out", () => {
    const text = "# top\n\na = 1\n# next\n[t]\n";

    expect(readTomlStatements(text).map(({ start, end }) => text.slice(start, end))).toEqual([
      "a = 1\n",
      "[t]\n",
    ]);
  });

  it.each([
    ['a = 1\nb = "open\n', 2],
    ["a = '''\n\n\n", 1],
    ["a = [1,\n2\n", 1],
    ["a = 1\n\nsecret words\n", 3],
    ["[table\n", 1],
    ["a =\n", 1],
    ["a = 1]\n", 1],
  ])("names the line it cannot read: %j", (text, line) => {
    let caught: unknown;
    try {
      readTomlStatements(text);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TomlSyntaxError);
    expect((caught as TomlSyntaxError).line).toBe(line);
    expect((caught as Error).message).not.toContain("secret");
  });
});

describe("unquoteToml", () => {
  it("takes the quotes and escapes off", () => {
    expect(
      ['"a\\tb"', "'a\\tb'", '"""\nlong"""', "'''raw'''", "42", '"'].map((raw) => unquoteToml(raw)),
    ).toEqual(["a\tb", "a\\tb", "long", "raw", "42", '"']);
  });
});
