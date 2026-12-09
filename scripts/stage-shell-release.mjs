// Copies the NSIS installer `tauri build` made into release/ under the fixed name the one-line
// installer downloads (scripts/install.ps1 fetches releases/latest/download/Uriel-win-x64-setup.exe).
// Run after the shell bundle; `pnpm run package:shell` does. Note `package:win` empties release/,
// so build the Electron zip first when making both.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(
  readFileSync(join(root, "apps", "shell", "src-tauri", "tauri.conf.json"), "utf8"),
);
const built = join(
  root,
  "apps",
  "shell",
  "src-tauri",
  "target",
  "release",
  "bundle",
  "nsis",
  `${config.productName}_${config.version}_x64-setup.exe`,
);
if (!existsSync(built)) {
  console.error(`No installer at ${built}. Run \`pnpm --filter @chorus/shell run bundle\` first.`);
  process.exit(1);
}
const releaseDir = join(root, "release");
mkdirSync(releaseDir, { recursive: true });
const staged = join(releaseDir, "Uriel-win-x64-setup.exe");
copyFileSync(built, staged);
console.log(`Staged ${staged} (from ${built}).`);
