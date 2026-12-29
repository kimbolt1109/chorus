import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_MAP = fileURLToPath(new URL("../../dist/index.js.map", import.meta.url));

interface SourceMap {
  sources: string[];
  sourcesContent: string[];
}

/** The source files that have changed, or are gone, since the bundle behind this source map was built. */
export function changedSinceBuild(sourceMapFile: string): string[] {
  const { sources, sourcesContent } = JSON.parse(readFileSync(sourceMapFile, "utf8")) as SourceMap;
  return sources.filter((source, index) => {
    const file = resolve(dirname(sourceMapFile), source);
    return !existsSync(file) || readFileSync(file, "utf8") !== sourcesContent[index];
  });
}

/** For tests of scripts that run the built server: without this they would try out an old one. */
export function requireServerBuild(): void {
  if (!existsSync(SOURCE_MAP)) {
    throw new Error("apps/server/dist is missing; run `pnpm run build` first");
  }
  const changed = changedSinceBuild(SOURCE_MAP);
  if (changed.length > 0) {
    throw new Error(
      `apps/server/dist is older than ${changed[0] ?? ""}; run \`pnpm run build\` first`,
    );
  }
}
