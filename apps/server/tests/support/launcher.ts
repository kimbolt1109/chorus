import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BUILT = fileURLToPath(new URL("../../dist/native/uriel-launcher.exe", import.meta.url));

/** The launcher `pnpm run build` made, or null on other systems and where cargo is missing. */
export const builtLauncher: string | null =
  process.platform === "win32" && existsSync(BUILT) ? BUILT : null;
