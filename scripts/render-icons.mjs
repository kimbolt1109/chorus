// Renders every app icon from the two logo SVGs in apps/web/public: the browser and phone icons, and
// the Windows icons the Tauri shell embeds (exe, taskbar, Start menu, tray, installer).
// Run after changing a logo SVG: `pnpm run icons`. Needs Playwright's Chromium
// (`pnpm --filter @chorus/web exec playwright install chromium`). No network is used.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "apps", "web", "public");
const iconsDir = join(root, "apps", "shell", "src-tauri", "icons");
/** The rounded tile, for places that show the icon as it is. */
const tile = readFileSync(join(publicDir, "uriel.svg"), "utf8");
/** Edge to edge with the flame inside the safe zone, for places that crop the icon to their own shape. */
const fullBleed = readFileSync(join(publicDir, "uriel-maskable.svg"), "utf8");
/** The tile with a larger flame, so it still reads at tray and taskbar sizes (32 px and below). */
const small = tile.replace(
  /(\s*<path [^>]*\/>)+/,
  (paths) =>
    `\n  <g transform="translate(50 49.5) scale(1.14) translate(-50 -49.5)">${paths}\n  </g>`,
);
if (small === tile) throw new Error("uriel.svg has no flame paths to enlarge");
const forSize = (size) => (size <= 32 ? small : tile);

const ICO_SIZES = [16, 24, 32, 48, 64, 256];
const PNG_OUTPUTS = [
  [join(publicDir, "icon-192.png"), tile, 192],
  [join(publicDir, "icon-512.png"), tile, 512],
  [join(publicDir, "icon-maskable-512.png"), fullBleed, 512],
  [join(publicDir, "apple-touch-icon-180.png"), fullBleed, 180],
  [join(iconsDir, "32x32.png"), small, 32],
  [join(iconsDir, "128x128.png"), tile, 128],
  [join(iconsDir, "128x128@2x.png"), tile, 256],
  [join(iconsDir, "icon.png"), tile, 512],
];

/** A Windows .ico whose images are PNGs, as the icon it replaces was. */
function encodeIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const render = async (svg, size) => {
    const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent"><img src="${src}" width="${size}" height="${size}" style="display:block"></body></html>`,
    );
    await page.locator("img").evaluate((img) => img.decode());
    return page.screenshot({
      clip: { x: 0, y: 0, width: size, height: size },
      omitBackground: true,
    });
  };

  for (const [file, svg, size] of PNG_OUTPUTS) {
    writeFileSync(file, await render(svg, size));
    process.stdout.write(`${relative(root, file)} ${size}x${size}\n`);
  }
  const images = [];
  for (const size of ICO_SIZES) images.push({ size, png: await render(forSize(size), size) });
  const icoFile = join(iconsDir, "icon.ico");
  writeFileSync(icoFile, encodeIco(images));
  process.stdout.write(`${relative(root, icoFile)} ${ICO_SIZES.join(",")}\n`);
} finally {
  await browser.close();
}
