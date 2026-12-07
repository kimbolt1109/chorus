import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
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
      Shiki is loaded lazily per language and theme, so it stays out of these
      groups and keeps its own on-demand chunks.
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
    /*
      The only chunk above 500 kB is Shiki's optional C++ grammar (`cpp`, about
      785 kB minified and 58 kB gzipped), fetched only when a diff actually
      contains C++ source. Every app, UI, and shared chunk is under 500 kB, so
      the limit sits just above that one on-demand grammar rather than dropping
      a supported language.
    */
    chunkSizeWarningLimit: 800,
  },
  test: { environment: "happy-dom", exclude: [...configDefaults.exclude, "tests/e2e/**"] },
});
