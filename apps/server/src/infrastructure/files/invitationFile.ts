import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";

import { AppError, type TerminalInvitation } from "@chorus/core";

import type { InvitationStore } from "@/domain/auth/terminalJoin.js";
import { windowsProgram } from "@/infrastructure/process/windowsPrograms.js";

/** Windows' name in every language for "whoever owns the file". */
const OWNER_RIGHTS = "*S-1-3-4";
const ICACLS_TIMEOUT_MS = 5_000;

/** A file that its owner alone can read: a folder may be shared with other accounts of the computer. */
export class InvitationFile implements InvitationStore {
  constructor(
    private readonly path: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  write(invitation: TerminalInvitation): void {
    try {
      this.remove();
      // The key goes in only once nobody else can open the file.
      writeFileSync(this.path, "", { flag: "wx", mode: 0o600 });
      if (this.platform === "win32") this.keepForOwner();
      writeFileSync(this.path, JSON.stringify(invitation));
    } catch (error) {
      throw new AppError(
        "conflict",
        "Uriel could not write a key that only you can read into its data folder, so a terminal cannot join.",
        { cause: error },
      );
    }
  }

  remove(): void {
    rmSync(this.path, { force: true, maxRetries: 3, retryDelay: 50 });
  }

  private keepForOwner(): void {
    execFileSync(
      windowsProgram("icacls"),
      [this.path, "/inheritance:r", "/grant:r", `${OWNER_RIGHTS}:F`],
      { stdio: "ignore", windowsHide: true, timeout: ICACLS_TIMEOUT_MS },
    );
  }
}
