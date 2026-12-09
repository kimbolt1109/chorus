// Builds a self-contained Windows x64 Chorus app (Electron runtime + bundled server, web UI and
// node-pty) under release/, then zips it as release/Chorus-win-x64.zip for a GitHub release.
// Run through `pnpm run package:win`, which builds the workspace first.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { rcedit } from "rcedit";

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("package:win builds the Windows x64 app and must run on Windows x64.");
}

const root = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const releaseDir = join(root, "release");
const outDir = join(releaseDir, "Chorus");
const appDir = join(outDir, "resources", "app");
const exePath = join(outDir, "Chorus.exe");
const zipPath = join(releaseDir, "Chorus-win-x64.zip");
const webDist = join(root, "apps", "web", "dist");
const iconSource = join(root, "apps", "web", "public", "icon-512.png");
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256];

const desktopRequire = createRequire(join(root, "apps", "desktop", "package.json"));
const serverRequire = createRequire(join(root, "apps", "server", "package.json"));
const electronDist = join(dirname(desktopRequire.resolve("electron/package.json")), "dist");
const nodePtyDir = dirname(serverRequire.resolve("node-pty/package.json"));

// Bundled CommonJS dependencies (ws, for one) call require() for Node built-ins; ESM output needs
// a real require in scope for those calls.
const REQUIRE_BANNER =
  "import { createRequire as __chorusCreateRequire } from 'node:module'; const require = __chorusCreateRequire(import.meta.url);";

// The packaged app runs its server through ELECTRON_RUN_AS_NODE on Electron 35's Node 22.
const BUNDLE_DEFAULTS = {
  bundle: true,
  platform: "node",
  target: "node22.16",
  logLevel: "warning",
  legalComments: "eof",
};

if (!existsSync(join(webDist, "index.html"))) {
  throw new Error("apps/web/dist is missing. Run `pnpm run build` first.");
}

await rm(releaseDir, { recursive: true, force: true });
await mkdir(releaseDir, { recursive: true });

step("Copying the Electron runtime");
await cp(electronDist, outDir, {
  recursive: true,
  filter: (source) => !source.endsWith("default_app.asar"),
});
await rename(join(outDir, "electron.exe"), exePath);
await rename(join(outDir, "LICENSE"), join(outDir, "LICENSE.electron.txt"));

step("Bundling the desktop shell and server");
await build({
  ...BUNDLE_DEFAULTS,
  entryPoints: [join(root, "apps", "desktop", "src", "main.ts")],
  format: "esm",
  outfile: join(appDir, "desktop", "dist", "main.js"),
  external: ["electron"],
  banner: { js: REQUIRE_BANNER },
});
await build({
  ...BUNDLE_DEFAULTS,
  entryPoints: [join(root, "apps", "desktop", "src", "preload.ts")],
  format: "cjs",
  outfile: join(appDir, "desktop", "dist", "preload.cjs"),
  external: ["electron"],
});
await build({
  ...BUNDLE_DEFAULTS,
  // esbuild's default for a node bundle prefers "main", which for jsonc-parser is a UMD file that
  // require()s its own parts by relative path at run time, and those are not in the bundle.
  mainFields: ["module", "main"],
  entryPoints: [join(root, "apps", "server", "src", "index.ts")],
  format: "esm",
  outfile: join(appDir, "server", "dist", "index.js"),
  external: ["node-pty", "bufferutil", "utf-8-validate"],
  banner: { js: REQUIRE_BANNER },
});

step("Copying the web UI and node-pty");
await cp(webDist, join(appDir, "web", "dist"), { recursive: true });
const ptyTarget = join(appDir, "node_modules", "node-pty");
await mkdir(ptyTarget, { recursive: true });
await cp(join(nodePtyDir, "package.json"), join(ptyTarget, "package.json"));
await cp(join(nodePtyDir, "LICENSE"), join(ptyTarget, "LICENSE"));
await cp(join(nodePtyDir, "lib"), join(ptyTarget, "lib"), {
  recursive: true,
  filter: (source) => !/\.(test\.js|map)$/.test(source),
});
await cp(join(nodePtyDir, "prebuilds", "win32-x64"), join(ptyTarget, "prebuilds", "win32-x64"), {
  recursive: true,
  filter: (source) => !source.endsWith(".pdb"),
});
await cp(join(root, "LICENSE"), join(appDir, "LICENSE"));

step("Building the console helper for timers");
execFileSync(process.execPath, [join(root, "scripts", "build-native.mjs")], { stdio: "inherit" });
const consoleHelper = join(root, "apps", "server", "dist", "native", "win-console-helper.exe");
if (existsSync(consoleHelper)) {
  await mkdir(join(appDir, "server", "dist", "native"), { recursive: true });
  await cp(consoleHelper, join(appDir, "server", "dist", "native", "win-console-helper.exe"));
} else {
  process.stdout.write(
    "  warning: win-console-helper.exe was not built (no .NET Framework compiler?); timers cannot type into other consoles.\n",
  );
}
await writeFile(
  join(appDir, "package.json"),
  `${JSON.stringify(
    {
      name: "chorus",
      productName: "Chorus",
      version,
      description: "A local workspace for Claude Code, Codex, Antigravity and ACP agents.",
      license: "MIT",
      type: "module",
      main: "desktop/dist/main.js",
    },
    null,
    2,
  )}\n`,
);

step("Setting the Chorus icon and version on Chorus.exe");
const iconPath = join(releaseDir, "chorus.ico");
await writeFile(iconPath, await buildIcon(iconSource, ICON_SIZES));
await rcedit(exePath, {
  icon: iconPath,
  "file-version": version,
  "product-version": version,
  "version-string": {
    CompanyName: "Chorus",
    FileDescription: "Chorus",
    InternalFilename: "Chorus",
    OriginalFilename: "Chorus.exe",
    ProductName: "Chorus",
    LegalCopyright: "Copyright (c) 2026 kimbolt1109. MIT License.",
  },
});
await rm(iconPath);

step("Checking that node-pty loads in the packaged runtime");
verifyNodePty(exePath, ptyTarget);

step("Zipping");
execFileSync(
  join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"),
  ["-a", "-c", "-f", zipPath, "-C", releaseDir, "Chorus"],
  { stdio: "inherit" },
);

const zipBytes = (await stat(zipPath)).size;
process.stdout.write(
  `\nChorus ${version} for Windows x64:\n  app  ${outDir}\n  zip  ${zipPath} (${formatMegabytes(zipBytes)})\n`,
);

function step(label) {
  process.stdout.write(`- ${label}\n`);
}

function formatMegabytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Renders the PNG at each size with System.Drawing and packs them into one .ico file. */
async function buildIcon(source, sizes) {
  const workDir = await mkdtemp(join(tmpdir(), "chorus-icon-"));
  try {
    const script = join(workDir, "resize.ps1");
    await writeFile(
      script,
      [
        "param([string]$Source, [string]$OutDir, [string]$Sizes)",
        "Add-Type -AssemblyName System.Drawing",
        "$image = [System.Drawing.Image]::FromFile($Source)",
        "foreach ($size in $Sizes.Split(',')) {",
        "  $bitmap = New-Object System.Drawing.Bitmap ([int]$size), ([int]$size)",
        "  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)",
        "  $graphics.InterpolationMode = 'HighQualityBicubic'",
        "  $graphics.SmoothingMode = 'HighQuality'",
        "  $graphics.PixelOffsetMode = 'HighQuality'",
        "  $graphics.CompositingQuality = 'HighQuality'",
        "  $graphics.DrawImage($image, 0, 0, [int]$size, [int]$size)",
        '  $bitmap.Save((Join-Path $OutDir "$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)',
        "  $graphics.Dispose()",
        "  $bitmap.Dispose()",
        "}",
        "$image.Dispose()",
      ].join("\r\n"),
    );
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        "-Source",
        source,
        "-OutDir",
        workDir,
        "-Sizes",
        sizes.join(","),
      ],
      { stdio: "inherit" },
    );
    const images = [];
    for (const size of sizes) {
      images.push({ size, png: await readFile(join(workDir, `${size}.png`)) });
    }
    return packIco(images);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** ICO container with PNG-compressed entries (supported since Windows Vista). */
function packIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = header.length + images.length * 16;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

/** Spawns a real pseudo-terminal through the packaged runtime, the way the server does. */
function verifyNodePty(runtime, modulePath) {
  const probe = [
    `const pty = require(${JSON.stringify(modulePath)});`,
    "const term = pty.spawn('cmd.exe', ['/d', '/c', 'echo chorus-pty-ok'], {});",
    "let output = '';",
    "term.onData((data) => { output += data; });",
    "term.onExit(() => {",
    "  if (!output.includes('chorus-pty-ok')) { console.error(output); process.exit(1); }",
    "  process.exit(0);",
    "});",
  ].join("\n");
  execFileSync(runtime, ["-e", probe], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: "inherit",
    timeout: 30_000,
  });
}
