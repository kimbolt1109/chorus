import { describe, expect, it } from "vitest";

import { mayEdit, PAIRING_FIELDS, pairingNotice } from "./pairing.js";

const LAN = "http://192.168.1.20:4317/pair";
const TAILSCALE = "http://100.84.12.7:4317/pair";
const NOT_ENCRYPTED = "This link is not encrypted.";

function rowsFor(urls: readonly string[], filesystemWrite = true): readonly string[] {
  const modal = pairingNotice({
    code: "K7Q-4XM",
    expiresAt: "2026-12-27T10:05:00.000Z",
    urls: [...urls],
    permissions: { filesystemWrite },
  });
  return modal.kind === "notice" ? modal.rows : [];
}

describe("pairingNotice", () => {
  it("warns that others can read a plain link, and what they could do with it", () => {
    const rows = rowsFor([LAN]);
    expect(rows).toContain("Code: K7Q-4XM");
    expect(rows[rows.indexOf(LAN) + 1]).toBe(
      "This link is not encrypted. On a shared or public Wi-Fi, others can read it and take over the phone's access, which is enough to run commands on this computer. Use it only on a Wi-Fi you trust. Anywhere else, use Tailscale on both devices.",
    );
  });

  it("says what the phone may do, and does not speak of commands for a view-only code", () => {
    expect(rowsFor([LAN]).join("\n")).toContain("Can edit: The phone can edit files, run commands");
    const viewOnly = rowsFor([LAN], false).join("\n");
    expect(viewOnly).toContain("View only: The phone can read everything");
    expect(viewOnly).toContain(NOT_ENCRYPTED);
    expect(viewOnly).not.toContain("run commands on this computer");
  });

  it("tells a Tailscale address apart without promising that it is one", () => {
    const rows = rowsFor([TAILSCALE, LAN]);
    expect(rows[rows.indexOf(TAILSCALE) + 1]).toContain("This looks like a Tailscale address.");
    expect(rows[rows.indexOf(TAILSCALE) + 1]).toContain("If you do not use Tailscale");
    expect(rows[rows.indexOf(LAN) + 1]).toContain(NOT_ENCRYPTED);
  });

  it("warns once for several addresses of the same kind", () => {
    const rows = rowsFor([LAN, "http://10.0.0.5:4317/pair"]);
    expect(rows.filter((row) => row.startsWith(NOT_ENCRYPTED))).toHaveLength(1);
  });

  it.each(["http://127.0.0.1:4317/pair", "http://localhost:4317/pair", "http://[::1]:4317/pair"])(
    "says that no phone can open %s, and where to change that",
    (url) => {
      const rows = rowsFor([url, LAN]);
      expect(rows[rows.indexOf(url) + 1]).toBe(
        "This address only works on this computer. To reach it from a phone, set the address Uriel listens on in the web app: Settings, Phone, Advanced.",
      );
      expect(rows[rows.indexOf(LAN) + 1]).toContain(NOT_ENCRYPTED);
    },
  );

  it.each(["https://uriel.example.test/pair", "http://127.0.0.1:4317/pair", "http://[::1]:4317/"])(
    "does not call %s unencrypted",
    (url) => {
      expect(rowsFor([url]).join("\n")).not.toContain(NOT_ENCRYPTED);
    },
  );
});

describe("the access choice", () => {
  it("offers both, as before with editing first", () => {
    const [field] = PAIRING_FIELDS;
    expect(field?.choices).toEqual(["Can edit", "View only"]);
    expect(mayEdit({ [field?.key ?? ""]: field?.value ?? "" })).toBe(true);
    expect(mayEdit({ [field?.key ?? ""]: "View only" })).toBe(false);
  });
});
