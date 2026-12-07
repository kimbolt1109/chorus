import type { HighlighterCore, LanguageRegistration } from "shiki/core";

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

const LANG_LOADERS: Record<string, () => Promise<{ default: LanguageRegistration[] }>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
};

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Map<string, Promise<void>>();

export function normalizeLanguage(raw?: string): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/^\./, "");
  const mapped = LANG_ALIASES[cleaned] ?? cleaned;
  return Object.prototype.hasOwnProperty.call(LANG_LOADERS, mapped) ? mapped : null;
}

export function languageForPath(path: string): string | null {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return null;
  return normalizeLanguage(path.slice(dot + 1));
}

async function getHighlighter(): Promise<HighlighterCore> {
  if (highlighterPromise === null) {
    highlighterPromise = Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
    ]).then(
      ([{ createCssVariablesTheme, createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
        createHighlighterCore({
          themes: [
            createCssVariablesTheme({
              name: "chorus-studio",
              variablePrefix: "--shiki-",
              variableDefaults: {},
              fontStyle: true,
            }),
          ],
          langs: [],
          engine: createJavaScriptRegexEngine({ forgiving: true }),
        }),
    );
  }
  return highlighterPromise;
}

async function ensureLanguage(highlighter: HighlighterCore, lang: string): Promise<void> {
  const existing = loadedLangs.get(lang);
  if (existing !== undefined) {
    await existing;
    return;
  }
  const loader = LANG_LOADERS[lang];
  if (loader === undefined) return;
  const loading = loader()
    .then((mod) => highlighter.loadLanguage(mod.default))
    .catch((error: unknown) => {
      loadedLangs.delete(lang);
      throw error;
    });
  loadedLangs.set(lang, loading);
  await loading;
}

export async function highlightCode(code: string, lang: string): Promise<string | null> {
  const normalized = normalizeLanguage(lang);
  if (!normalized || code.length > 100_000) return null;
  try {
    const highlighter = await getHighlighter();
    await ensureLanguage(highlighter, normalized);
    return highlighter.codeToHtml(code, {
      lang: normalized,
      theme: "chorus-studio",
    });
  } catch {
    return null;
  }
}
