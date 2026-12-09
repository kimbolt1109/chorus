import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { decodeAll, expand, parseShellFolderValues, resolveKnownFolders } from "./knownFolders.js";

/** "바탕 화면" as the Korean console code page (CP949) writes it, which is what reg.exe prints. */
const DESKTOP_CP949 = Buffer.from([0xb9, 0xd9, 0xc5, 0xc1, 0x20, 0xc8, 0xad, 0xb8, 0xe9]);
/** "문서" in CP949. */
const DOCUMENTS_CP949 = Buffer.from([0xb9, 0xae, 0xbc, 0xad]);

function registryOutput(lines: Array<[string, Buffer]>): Buffer {
  const parts: Buffer[] = [
    Buffer.from("\r\nHKEY_CURRENT_USER\\Software\\Explorer\\User Shell Folders\r\n"),
  ];
  for (const [name, value] of lines) {
    parts.push(
      Buffer.from(`    ${name}    REG_EXPAND_SZ    `, "latin1"),
      value,
      Buffer.from("\r\n"),
    );
  }
  return Buffer.concat(parts);
}

describe("reading reg query output", () => {
  it("keeps each value as the bytes reg.exe wrote", () => {
    const output = registryOutput([
      ["Desktop", Buffer.concat([Buffer.from("%USERPROFILE%\\OneDrive\\"), DESKTOP_CP949])],
      ["{374DE290-123F-4565-9164-39C4925E467B}", Buffer.from("%USERPROFILE%\\Downloads")],
    ]);
    const values = parseShellFolderValues(output);
    expect([...values.keys()]).toEqual(["Desktop", "{374DE290-123F-4565-9164-39C4925E467B}"]);
    expect(values.get("{374DE290-123F-4565-9164-39C4925E467B}")?.toString("utf8")).toBe(
      "%USERPROFILE%\\Downloads",
    );
  });

  it("ignores header lines and values with spaces in their names", () => {
    const output = registryOutput([["Local AppData", Buffer.from("%USERPROFILE%\\AppData")]]);
    expect(parseShellFolderValues(output).size).toBe(0);
  });

  it("decodes Korean bytes once the UTF-8 reading fails", () => {
    // Strict UTF-8 rejects these bytes, so the Korean reading is the first that fits.
    expect(decodeAll(DESKTOP_CP949)[0]).toBe("바탕 화면");
  });

  it("reads plain ASCII and UTF-8 first", () => {
    expect(decodeAll(Buffer.from("Downloads", "utf8"))[0]).toBe("Downloads");
    expect(decodeAll(Buffer.from("문서", "utf8"))[0]).toBe("문서");
  });

  it("fills in variables whatever their case", () => {
    expect(expand("%userprofile%\\x", { USERPROFILE: "C:\\Users\\me" })).toBe("C:\\Users\\me\\x");
    expect(expand("%NOPE%\\x", {})).toBe("%NOPE%\\x");
  });
});

describe.runIf(process.platform === "win32")("resolving known folders on Windows", () => {
  let home = "";

  afterEach(() => {
    if (home !== "") rmSync(home, { recursive: true, force: true });
    home = "";
  });

  function makeHome(): string {
    home = mkdtempSync(join(tmpdir(), "chorus-known-"));
    mkdirSync(join(home, "OneDrive", "바탕 화면"), { recursive: true });
    mkdirSync(join(home, "OneDrive", "문서"), { recursive: true });
    mkdirSync(join(home, "Downloads"));
    return home;
  }

  it("finds the Korean Desktop and Documents that OneDrive moved", async () => {
    const root = makeHome();
    const output = registryOutput([
      ["Desktop", Buffer.concat([Buffer.from("%USERPROFILE%\\OneDrive\\"), DESKTOP_CP949])],
      ["Personal", Buffer.concat([Buffer.from("%USERPROFILE%\\OneDrive\\"), DOCUMENTS_CP949])],
      ["{374DE290-123F-4565-9164-39C4925E467B}", Buffer.from("%USERPROFILE%\\Downloads")],
    ]);
    const known = await resolveKnownFolders({
      home: root,
      env: { USERPROFILE: root, OneDrive: join(root, "OneDrive") },
      readRegistry: async () => output,
    });
    expect(known.desktop).toBe(join(root, "OneDrive", "바탕 화면"));
    expect(known.documents).toBe(join(root, "OneDrive", "문서"));
    expect(known.downloads).toBe(join(root, "Downloads"));
    expect(known.oneDrive).toEqual([join(root, "OneDrive")]);
  });

  it("falls back to the usual folder names when the registry cannot be read", async () => {
    const root = makeHome();
    mkdirSync(join(root, "Documents"));
    const known = await resolveKnownFolders({
      home: root,
      env: {},
      readRegistry: async () => null,
    });
    expect(known.desktop).toBeNull();
    expect(known.documents).toBe(join(root, "Documents"));
    expect(known.downloads).toBe(join(root, "Downloads"));
    expect(known.oneDrive).toEqual([join(root, "OneDrive")]);
  });

  it("drops a registry path that does not exist and uses the fallback", async () => {
    const root = makeHome();
    const output = registryOutput([["Desktop", Buffer.from("%USERPROFILE%\\Gone")]]);
    const known = await resolveKnownFolders({
      home: root,
      env: { USERPROFILE: root },
      readRegistry: async () => output,
    });
    expect(known.desktop).toBeNull();
  });
});
