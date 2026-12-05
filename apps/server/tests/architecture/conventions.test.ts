import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const WORKSPACE = fileURLToPath(new URL("../../../../", import.meta.url));
const SKIP_DIRS = new Set(["node_modules", "dist", ".turbo", "coverage"]);
const SOURCE_FILE = /\.(ts|tsx|mts)$/;
const IMPORT_SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

interface SourceFile {
  path: string;
  text: string;
  isTest: boolean;
}

function listSources(root: string): SourceFile[] {
  const out: SourceFile[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (SOURCE_FILE.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        const path = join(dir, entry.name);
        const rel = relative(WORKSPACE, path).split(sep).join("/");
        out.push({
          path: rel,
          text: readFileSync(path, "utf8"),
          isTest: /\.test\.tsx?$/.test(entry.name) || rel.includes("/tests/"),
        });
      }
    }
  };
  walk(root);
  return out;
}

function importsOf(text: string): string[] {
  return [...text.matchAll(IMPORT_SPECIFIER)].map((match) => match[1] ?? "");
}

function appDirs(): string[] {
  return readdirSync(join(WORKSPACE, "apps"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(WORKSPACE, "apps", entry.name));
}

const appFiles = appDirs().flatMap((dir) => [
  ...listSources(join(dir, "src")),
  ...listSources(join(dir, "tests")),
]);
const appProductionFiles = appFiles.filter((file) => !file.isTest);
const coreProductionFiles = listSources(join(WORKSPACE, "packages", "core", "src")).filter(
  (file) => !file.isTest && !file.path.endsWith(".fixtures.ts"),
);
const serverLayerFiles = appProductionFiles.filter((file) =>
  file.path.startsWith("apps/server/src/"),
);

function layerOf(path: string): string | null {
  const match = /^apps\/server\/src\/([^/]+)\//.exec(path);
  return match?.[1] ?? null;
}

describe("workspace conventions (CLAUDE.md, ADR 003, ADR 005)", () => {
  it("finds the sources it is meant to check", () => {
    expect(serverLayerFiles.length).toBeGreaterThan(10);
    expect(coreProductionFiles.length).toBeGreaterThan(10);
  });

  it("never imports with ../ inside an app", () => {
    const offenders = appFiles.flatMap((file) =>
      importsOf(file.text)
        .filter((spec) => spec.startsWith("../"))
        .map((spec) => `${file.path} imports ${spec}`),
    );
    expect(offenders).toEqual([]);
  });

  it("keeps test support out of production code", () => {
    const offenders = appProductionFiles.flatMap((file) =>
      importsOf(file.text)
        .filter((spec) => spec.startsWith("@tests/"))
        .map((spec) => `${file.path} imports ${spec}`),
    );
    expect(offenders).toEqual([]);
  });

  it("reads process.env only in each app's src/config.ts", () => {
    const offenders = appProductionFiles
      .filter((file) => !/^apps\/[^/]+\/src\/config\.ts$/.test(file.path))
      .filter((file) => /\bprocess\.env\b/.test(file.text))
      .map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("follows the server's layer arrows", () => {
    const forbidden: Record<string, string[]> = {
      api: ["infrastructure"],
      domain: ["api", "infrastructure", "config"],
      infrastructure: ["api"],
      lib: ["api", "domain", "infrastructure", "config"],
    };
    const offenders = serverLayerFiles.flatMap((file) => {
      const layer = layerOf(file.path);
      const banned = layer === null ? [] : (forbidden[layer] ?? []);
      return importsOf(file.text)
        .filter((spec) =>
          banned.some((target) => spec === `@/${target}.js` || spec.startsWith(`@/${target}/`)),
        )
        .map((spec) => `${file.path} (${layer}) imports ${spec}`);
    });
    expect(offenders).toEqual([]);
  });

  it("keeps @chorus/core pure: no node: modules, no process, no apps", () => {
    const offenders = coreProductionFiles.flatMap((file) => [
      ...importsOf(file.text)
        .filter(
          (spec) =>
            spec.startsWith("node:") || spec.startsWith("@/") || spec.startsWith("@chorus/"),
        )
        .map((spec) => `${file.path} imports ${spec}`),
      ...(/\bprocess\.(env|argv|cwd|exit)\b/.test(file.text)
        ? [`${file.path} touches process`]
        : []),
    ]);
    expect(offenders).toEqual([]);
  });

  it("has no grab-bag modules", () => {
    const offenders = [...appProductionFiles, ...coreProductionFiles]
      .map((file) => file.path)
      .filter((path) => /\/(utils|helpers|constants|misc|common)\.(ts|tsx)$/.test(path));
    expect(offenders).toEqual([]);
  });
});
