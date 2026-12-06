import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/", "**/node_modules/", "docs/research/"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // The service worker is plain JS with service-worker globals; it is not a module.
    files: ["apps/web/public/*.js"],
    languageOptions: {
      globals: {
        self: "readonly",
        caches: "readonly",
        clients: "readonly",
        fetch: "readonly",
        Response: "readonly",
        URL: "readonly",
        Promise: "readonly",
      },
    },
  },
  prettier,
);
