const FOLDER_CHANGERS = new Set(["cd", "chdir", "pushd", "set-location", "sl", "push-location"]);
const FOLDER_RETURNERS = new Set(["popd", "pop-location"]);

/** The folder before this one, as `cd` spells it. */
export const FOLDER_BEFORE = "-";

interface FolderOptions {
  names: readonly string[];
  /** The options end at the first other word, which begins a subcommand or another program. */
  endAtWord?: true;
  /** Other options that take the next word with them. */
  withValue?: readonly string[];
}

const FOLDER_OPTIONS: ReadonlyMap<string, FolderOptions> = new Map<string, FolderOptions>([
  ["git", { names: ["-C"], endAtWord: true, withValue: ["-c"] }],
  ["env", { names: ["-C", "--chdir"], endAtWord: true, withValue: ["-u", "--unset"] }],
  ["make", { names: ["-C", "--directory"] }],
  ["npm", { names: ["-C", "--prefix"] }],
  ["pnpm", { names: ["-C", "--dir"] }],
  ["yarn", { names: ["--cwd"] }],
  ["bun", { names: ["--cwd"] }],
]);

/** Where `cd` and its like go: home without a word. Undefined for a program that goes nowhere. */
export function folderGoneTo(program: string, args: readonly string[]): string | undefined {
  if (FOLDER_RETURNERS.has(program)) return FOLDER_BEFORE;
  if (!FOLDER_CHANGERS.has(program)) return undefined;
  const isFolder = (arg: string) =>
    arg === FOLDER_BEFORE || !(arg.startsWith("-") || /^\/d$/i.test(arg));
  return args.find(isFolder) ?? "~";
}

/** The folders that options such as `git -C` have a program run in, and what is left of its words. */
export function namedFolders(
  program: string,
  args: readonly string[],
): { folders: string[]; rest: string[] } {
  const options = FOLDER_OPTIONS.get(program);
  if (options === undefined) return { folders: [], rest: [...args] };
  const { names, endAtWord = false, withValue = [] } = options;
  const folders: string[] = [];
  const rest: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] ?? "";
    const isVariable = program === "env" && /^\w+=/.test(arg);
    if (endAtWord && !arg.startsWith("-") && !isVariable) return { folders, rest: args.slice(at) };
    if (arg === "--") return { folders, rest: [...rest, ...args.slice(endAtWord ? at + 1 : at)] };
    const attached = names.map((name) => valueIn(arg, name)).find((value) => value !== undefined);
    if (attached !== undefined) {
      folders.push(attached);
    } else if (names.includes(arg) || withValue.includes(arg)) {
      at += 1;
      const value = args[at];
      if (names.includes(arg) && value !== undefined) folders.push(value);
    } else if (!endAtWord) {
      rest.push(arg);
    }
  }
  return { folders, rest };
}

/** The value written in one word with its option: `--prefix=a` or `-Ca`. */
function valueIn(arg: string, name: string): string | undefined {
  const start = name.startsWith("--") ? `${name}=` : name;
  return arg !== name && arg.startsWith(start) ? arg.slice(start.length) : undefined;
}
