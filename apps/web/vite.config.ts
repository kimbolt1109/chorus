import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

/** The app version, from this package's manifest, written into the bundle as `__URIEL_VERSION__`. */
const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

export default defineConfig({
  plugins: [react()],
  define: { __URIEL_VERSION__: JSON.stringify(manifest.version) },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/ws": { target: "http://127.0.0.1:3001", ws: true },
      "/api": { target: "http://127.0.0.1:3001" },
    },
  },
  build: {
    /*
      Vite 8 bundles with Rolldown, so chunking uses `output.codeSplitting`
      instead of Rollup's `manualChunks`. React, the terminal, and the shared
      core+zod layer are the modules that otherwise sit in the eager app chunk.
      Shiki uses `shiki/core` + the JavaScript regex engine and loads only the
      supported language grammars on demand, keeping every chunk under 500 kB.
    */
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "xterm", test: /node_modules[\\/]@xterm[\\/]/, priority: 40 },
            {
              name: "react",
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 40,
            },
            { name: "zod", test: /node_modules[\\/]zod[\\/]/, priority: 30 },
            { name: "chorus", test: /packages[\\/]core[\\/]dist[\\/]/, priority: 30 },
          ],
        },
      },
    },
  },
  test: {
    environment: "happy-dom",
    exclude: [...configDefaults.exclude, "tests/e2e/**"],
    setupFiles: ["src/lib/patientQueries.fixtures.ts"],
    // A test that types and clicks through a whole page works for seconds when the PC is busy.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
