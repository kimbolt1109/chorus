import { describe, expect, it } from "vitest";

import { TokenVaultError } from "@/domain/backends/tokenVault.js";

import { DpapiTokenVault, type PowerShellRunner } from "./dpapiVault.js";

const PLAIN_TOKEN = "synthetic-vault-token-8f3a";

interface Call {
  script: string;
  stdin: string;
}

function recordingRunner(stdout: string, exitCode: number | null = 0): [PowerShellRunner, Call[]] {
  const calls: Call[] = [];
  const run: PowerShellRunner = (script, stdin) => {
    calls.push({ script, stdin });
    return Promise.resolve({ stdout, exitCode });
  };
  return [run, calls];
}

describe("DpapiTokenVault", () => {
  it("says the vault needs Windows when it runs anywhere else", async () => {
    const [run, calls] = recordingRunner("");
    const vault = new DpapiTokenVault({ platform: "linux", run });

    await expect(vault.protect(PLAIN_TOKEN)).rejects.toThrow(/needs Windows/);
    await expect(vault.unprotect("c2VhbGVk")).rejects.toBeInstanceOf(TokenVaultError);
    expect(calls).toEqual([]);
  });

  it("reports the non-Windows failure as unsupported", async () => {
    const vault = new DpapiTokenVault({ platform: "darwin" });

    await expect(vault.protect(PLAIN_TOKEN)).rejects.toMatchObject({ code: "unsupported" });
  });

  it("hands the token to PowerShell on standard input and never on the command line", async () => {
    const [run, calls] = recordingRunner("c2VhbGVk");
    const vault = new DpapiTokenVault({ platform: "win32", run });

    const sealed = await vault.protect(PLAIN_TOKEN);

    expect(sealed).toBe("c2VhbGVk");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.stdin).toBe(PLAIN_TOKEN);
    expect(calls[0]?.script).not.toContain(PLAIN_TOKEN);
    expect(calls[0]?.script).toContain("CurrentUser");
  });

  it("decodes the unsealed bytes from base64 as UTF-8", async () => {
    const encoded = Buffer.from("tokén-€", "utf8").toString("base64");
    const [run, calls] = recordingRunner(`${encoded}\r\n`);
    const vault = new DpapiTokenVault({ platform: "win32", run });

    const plain = await vault.unprotect("c2VhbGVk");

    expect(plain).toBe("tokén-€");
    expect(calls[0]?.stdin).toBe("c2VhbGVk");
  });

  it("fails with an error that does not repeat the token when PowerShell fails", async () => {
    const [run] = recordingRunner("", 1);
    const vault = new DpapiTokenVault({ platform: "win32", run });

    const failure = await vault.protect(PLAIN_TOKEN).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(TokenVaultError);
    expect(String((failure as Error).message)).not.toContain(PLAIN_TOKEN);
    expect(JSON.stringify(failure)).not.toContain(PLAIN_TOKEN);
  });

  it("rejects output that is not base64", async () => {
    const [run] = recordingRunner("not base64 !!");
    const vault = new DpapiTokenVault({ platform: "win32", run });

    await expect(vault.protect(PLAIN_TOKEN)).rejects.toBeInstanceOf(TokenVaultError);
    await expect(vault.unprotect("c2VhbGVk")).rejects.toBeInstanceOf(TokenVaultError);
  });

  it.runIf(process.platform === "win32")(
    "round-trips a token through the real Windows vault",
    async () => {
      const vault = new DpapiTokenVault();

      const sealed = await vault.protect(PLAIN_TOKEN);

      expect(sealed).not.toContain(PLAIN_TOKEN);
      expect(Buffer.from(sealed, "base64").toString("utf8")).not.toContain(PLAIN_TOKEN);
      expect(await vault.unprotect(sealed)).toBe(PLAIN_TOKEN);
    },
    60_000,
  );

  it.runIf(process.platform === "win32")(
    "round-trips a token with non-ASCII characters",
    async () => {
      const vault = new DpapiTokenVault();
      const unicode = "töken-€-токен";

      expect(await vault.unprotect(await vault.protect(unicode))).toBe(unicode);
    },
    60_000,
  );
});
