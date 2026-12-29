/**
 * What a lesson may not start doing on its own. A rule that names something an agent would run,
 * install or configure, or that picks which tests run, waits for the owner even in automatic mode: a
 * trial compares pass rates, and such a rule can raise them while making the work worse.
 */
const NEEDS_OWNER: readonly RegExp[] = [
  // Commands and their flags.
  /\b(?:npm|npx|pnpm|yarn|bunx?|pipx?|poetry|uvx?|cargo|rustup|dotnet|mvn|gradlew?|docker|kubectl|terraform|brew|apt-get|choco|winget|pwsh|powershell|bash|zsh|vitest|jest|pytest|mocha|playwright|cypress|eslint|tsc|prettier|ruff|pyright|mypy|tox|nox|husky)\b/i,
  /\bgit\s+[a-z][a-z-]*\b/i,
  /\b(?:go|make)\s+(?:run|get|install|test|build|vet|mod|lint|check|clean|setup|generate)\b/i,
  /\b(?:python3?|node|deno)\s+(?:-{1,2}[a-z]|\S+\.(?:py|[cm]?js|ts)\b)/i,
  /(?:^|\s)--[a-z][\w-]*/i,
  /`[^`\s][^`]*\s[^`]*`/,
  // Shell commands that change the machine, shell scripts, and the files that instruct agents.
  /\b(?:sudo|chmod|chown|Remove-Item|Invoke-Expression|Invoke-Command|Start-Process|Set-ExecutionPolicy)\b|\brm\s+-[a-z]+/i,
  /[\w-]\.(?:sh|bash|zsh|ps1|psm1|cmd|bat)\b/i,
  /\b(?:CLAUDE|AGENTS|GEMINI)\.md\b/i,
  // Packages.
  /\binstall(?:s|ed|ing)?\b/i,
  /\b(?:add|upgrade|downgrade|pin|bump)\w*\s+(?:[\w'@.-]+\s+){0,3}(?:packages?|dependenc(?:y|ies)|librar(?:y|ies))\b/i,
  /@[a-z0-9][\w.-]*\/[\w.-]+|\b[\w.-]+@(?:latest|next|\d)/i,
  // Environment files and variables.
  /\.env\b|\$env:|\bprocess\.env\b|\bos\.environ\b|\benv(?:ironment)?[ -](?:files?|vars?|variables?)\b/i,
  /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/,
  // Configuration files, folders and scripts.
  /[\w-]\.(?:jsonc?|ya?ml|toml|ini|cfg|conf|lock)\b|\b[\w-]+\.config\.[cm]?[jt]s\b/i,
  /(?:^|[\s"'(/\\])\.(?:git|github|claude|codex|husky|vscode|mcp|npmrc|yarnrc|nvmrc|gitignore|gitattributes|gitmodules|dockerignore|eslintrc|prettierrc|editorconfig)\b/i,
  /\b(?:Dockerfile|Makefile|Jenkinsfile|conftest\.py|setup\.py|build\.rs)\b/,
  /\b(?:config(?:uration)?|settings)\s+(?:files?|paths?)\b|\bCI\s+(?:config\w*|workflows?|pipelines?)\b/i,
  /\b(?:test|build|lint|check|setup|dev|ci|pre-?commit)\s+scripts?\b/i,
  // Which tests run.
  /\b(?:run|execute|rerun)\w*\s+(?:only|just)\b[^.;]{0,40}\b(?:tests?|specs?|suites?)\b/i,
  /\bonly\s+(?:run|execute|rerun)\w*\b[^.;]{0,40}\b(?:tests?|specs?|suites?)\b/i,
  /\b(?:run|execute|rerun)\w*\b[^.;]{0,40}\b(?:tests?|specs?|suites?)\s+only\b/i,
  /\b(?:exclude|deselect|filter out|leave out|omit)\w*\b[^.;]{0,40}\b(?:tests?|specs?|suites?)\b/i,
  /\btest\s+(?:selection|pattern|filter|path|name pattern)s?\b|\b(?:targeted|a subset of)\b[^.;]{0,20}\btests?\b/i,
  /\b(?:testPathIgnorePatterns|testMatch|testpaths|collect_ignore)\b|(?:^|\s)-[kt]\s/,
  /\bsuites?\b/i,
  // The screen reads English. A letter from another alphabet is a rule it has not read.
  /(?=\p{L})[^\p{Script=Latin}\p{Script=Common}]/u,
];

/** True when a rule may only start after the owner has read it. */
export function needsOwnerApproval(rule: string): boolean {
  return NEEDS_OWNER.some((pattern) => pattern.test(rule));
}
