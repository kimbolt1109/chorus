import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Plain CSS is global: a class two folders define on its own is styled by whichever stylesheet
// loads last. That is how the keybindings table's `.keys` once stretched every shortcut hint.
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
// The global layer: resets and forced-colors overrides that name components on purpose.
const GLOBAL_LAYER = "ui/base.css";

describe("stylesheet ownership", () => {
  it("defines each standalone class in only one feature or UI folder", () => {
    const owners = new Map<string, Set<string>>();
    for (const file of cssFiles(SRC)) {
      const path = relative(SRC, file).split(sep).join("/");
      if (path === GLOBAL_LAYER) continue;
      const folder = path.split("/").slice(0, 2).join("/");
      for (const name of standaloneClasses(readFileSync(file, "utf8"))) {
        owners.set(name, (owners.get(name) ?? new Set()).add(folder));
      }
    }
    const shared = [...owners]
      .filter(([, folders]) => folders.size > 1)
      .map(([name, folders]) => `.${name}: ${[...folders].sort().join(", ")}`);
    expect(shared).toEqual([]);
  });

  it("reads only selectors that are exactly one class", () => {
    const css = `
      /* .commented { } */
      .alone, .grouped { color: red; }
      .btn--primary kbd { color: blue; }
      .input.is-hover { color: green; }
      @media (max-width: 819px) { .nested { display: none; } }
    `;
    expect([...standaloneClasses(css)].sort()).toEqual(["alone", "grouped", "nested"]);
  });
});

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(path);
    return entry.name.endsWith(".css") ? [path] : [];
  });
}

function standaloneClasses(css: string): Set<string> {
  const names = new Set<string>();
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of source.matchAll(/([^{}]+)\{/g)) {
    const prelude = (match[1] ?? "").trim();
    if (prelude.startsWith("@")) continue;
    for (const selector of prelude.split(",")) {
      const name = /^\.([A-Za-z0-9_-]+)$/.exec(selector.trim())?.[1];
      if (name !== undefined) names.add(name);
    }
  }
  return names;
}
