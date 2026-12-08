import { AppError } from "@chorus/core";

/**
 * Seals a backend's token for storage. The sealed text is opaque to everything but the vault, and
 * it is the only form of a token that is ever written to the database.
 */
export interface TokenVault {
  protect(plain: string): Promise<string>;
  unprotect(sealed: string): Promise<string>;
}

/** The vault cannot seal or unseal: wrong platform, or the operating system refused. */
export class TokenVaultError extends AppError {
  constructor(code: "unsupported" | "internal", message: string, options?: { cause?: unknown }) {
    super(code, message, options);
  }
}
