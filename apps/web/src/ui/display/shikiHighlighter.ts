import type { Highlighter } from "shiki/bundle/web";

const LANG_ALIASES: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  mts: "typescript",
  cts: "typescript",
  py: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  ps1: "powershell",
  pwsh: "powershell",
  yml: "yaml",
  md: "markdown",
  jsonc: "jsonc",
  json: "json",
  html: "html",
  css: "css",
  sql: "sql",
  diff: "diff",
  rust: "rust",
  rs: "rust",
  go: "go",
  toml: "toml",
};

const SUPPORTED = new Set([
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "json",
  "jsonc",
  "css",
  "html",
  "bash",
  "powershell",
  "python",
  "markdown",
  "yaml",
  "sql",
  "diff",
  "rust",
  "go",
  "toml",
]);

let highlighterPromise: Promise<Highlighter> | null = null;
const loadedLangs = new Set<string>();

export function normalizeLanguage(raw?: string): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/^\./, "");
  const mapped = LANG_ALIASES[cleaned] ?? cleaned;
  return SUPPORTED.has(mapped) ? mapped : null;
}

export function languageForPath(path: string): string | null {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return null;
  return normalizeLanguage(path.slice(dot + 1));
}

async function getHighlighter(): Promise<Highlighter> {
  if (highlighterPromise === null) {
    highlighterPromise = Promise.all([import("shiki/bundle/web"), import("shiki/core")]).then(
      ([{ createHighlighter }, { createCssVariablesTheme }]) =>
        createHighlighter({
          themes: [
            createCssVariablesTheme({
              name: "chorus-studio",
              variablePrefix: "--shiki-",
              variableDefaults: {},
              fontStyle: true,
            }),
          ],
          langs: [],
        }),
    );
  }
  return highlighterPromise;
}

export async function highlightCode(code: string, lang: string): Promise<string | null> {
  const normalized = normalizeLanguage(lang);
  if (!normalized || code.length > 100_000) return null;
  try {
    const highlighter = await getHighlighter();
    if (!loadedLangs.has(normalized)) {
      await highlighter.loadLanguage(normalized as Parameters<Highlighter["loadLanguage"]>[0]);
      loadedLangs.add(normalized);
    }
    return highlighter.codeToHtml(code, {
      lang: normalized,
      theme: "chorus-studio",
    });
  } catch {
    return null;
  }
}
