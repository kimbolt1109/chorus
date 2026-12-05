// Authoring aid, not a build step: the HTML pages are complete static files.
// Run `node docs/design/paper/tools/sync.mjs` after editing icons.svg or a partial to refresh
// the regions marked in each page:
//   <!-- @sprite --> ... <!-- @end sprite -->
//   <!-- @include sidebar active=thread-reconnect --> ... <!-- @end include -->
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sprite = readFileSync(join(root, "icons.svg"), "utf8").trim();
const pages = [
  join(root, "index.html"),
  ...readdirSync(join(root, "mockups"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => join(root, "mockups", name)),
].filter((page) => existsSync(page));

function renderPartial(name, args) {
  const source = readFileSync(join(root, "mockups", "partials", `${name}.html`), "utf8").trim();
  const active = args.active;
  if (!active) return source;
  return source.replace(`data-nav="${active}"`, `data-nav="${active}" aria-current="page"`);
}

function parseArgs(text) {
  const args = {};
  for (const match of text.matchAll(/(\w+)=(\S+)/g)) args[match[1]] = match[2];
  return args;
}

for (const page of pages) {
  const before = readFileSync(page, "utf8");
  const after = before
    .replace(
      /<!-- @sprite -->[\s\S]*?<!-- @end sprite -->/,
      () => `<!-- @sprite -->\n${sprite}\n<!-- @end sprite -->`,
    )
    .replace(
      /<!-- @include (\S+)((?: \w+=\S+)*) -->[\s\S]*?<!-- @end include -->/g,
      (_whole, name, rest) =>
        `<!-- @include ${name}${rest} -->\n${renderPartial(name, parseArgs(rest))}\n<!-- @end include -->`,
    );
  if (after !== before) writeFileSync(page, after);
}
