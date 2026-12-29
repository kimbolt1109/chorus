import type { RuntimeRequest } from "@chorus/core";

import { relativeToRoot } from "./workspacePaths";

type Shell = Extract<RuntimeRequest, { kind: "approval" }>["shell"];

/** Programs that only read and print, with all options but the one of SETS_VARIABLE. */
const READS_WITH_ANY_OPTION = new Set([
  "ls",
  "dir",
  "pwd",
  "cat",
  "type",
  "head",
  "tail",
  "wc",
  "which",
  "where",
  "whoami",
  "stat",
  "du",
  "df",
  "echo",
  "get-childitem",
  "gci",
  "get-content",
  "gc",
  "select-string",
  "sls",
  "get-location",
  "test-path",
  "get-item",
  "measure-object",
]);

/** PowerShell's -OutVariable and the like, whose text the next command can take for its options. */
const SETS_VARIABLE = /^[-\u2013-\u2015](?:[oewi]v|(?:out|error|warning|information)v\w*)(?::|$)/i;

/**
 * The options of a program known to do nothing but read and print. The rest can start a program,
 * write a file, read a configuration that names a program, or are new: nobody has looked at them.
 */
interface HarmlessOptions {
  /** Letters that can stand together, as in `-la`. */
  flags: string;
  /** Letters that always take the rest of their word, or the next one, as their value. */
  values?: string;
  /** Names behind `--`. The program may accept shortened ones; those are not listed. */
  long?: string;
  /** Whole words that begin with a single `-`. */
  words?: string;
  /** What the words that are no options may be; omitted when any will do. */
  operands?(operands: readonly string[]): boolean;
}

interface OptionList extends Pick<HarmlessOptions, "flags" | "operands"> {
  values: string;
  long: ReadonlySet<string>;
  words: ReadonlySet<string>;
}

const DIGITS = "0123456789";
const names = (list = ""): ReadonlySet<string> => new Set(list.split(/\s+/).filter(Boolean));
const optionList = ({
  flags,
  values = "",
  long,
  words,
  operands,
}: HarmlessOptions): OptionList => ({
  flags,
  values,
  long: names(long),
  words: names(words),
  operands,
});

/** `+!program` makes a pager start a program; a line number and the end of the file are harmless. */
const pagerOperands = (operands: readonly string[]): boolean =>
  operands.every((operand) => !operand.startsWith("+") || /^\+(?:\d+|G)$/.test(operand));

const PROGRAMS = new Map<string, OptionList>(
  Object.entries<HarmlessOptions>({
    grep: {
      flags: "acEFGhHiIlLnoPqrRsTuUvVwxyzZ" + DIGITS,
      values: "ABCefmdD",
      long: `after-context basic-regexp before-context binary-files byte-offset color colour context
        count dereference-recursive directories exclude exclude-dir exclude-from extended-regexp file
        files-with-matches files-without-match fixed-strings ignore-case include initial-tab
        invert-match line-buffered line-number line-regexp max-count no-filename no-ignore-case
        no-messages null null-data only-matching perl-regexp quiet recursive regexp silent text
        with-filename word-regexp`,
    },
    rg: {
      flags: "abcFHiILlnNopPqsSuUvVwx0.",
      values: "ABCeEfgjmMrtT",
      long: `after-context before-context byte-offset case-sensitive color column context count
        count-matches crlf encoding file files files-with-matches files-without-match fixed-strings
        follow glob heading hidden iglob ignore-case ignore-file include-zero invert-match json
        line-number line-regexp max-columns max-count max-depth max-filesize multiline
        multiline-dotall no-config no-filename no-heading no-ignore no-ignore-dot no-ignore-global
        no-ignore-parent no-ignore-vcs no-line-number no-messages null only-matching passthru pcre2
        pretty quiet regexp replace smart-case sort sortr stats text threads trim type type-list
        type-not unrestricted version vimgrep with-filename word-regexp`,
    },
    ag: {
      flags: "acfFHilLnQrRsSuUvw0",
      values: "ABCgGm",
      long: `after all-text all-types before case-sensitive color column context count depth
        file-search-regex filename files-with-matches files-without-matches follow group heading
        hidden ignore ignore-case ignore-dir invert-match literal max-count nocolor nofilename
        nogroup noheading nonumbers numbers only-matching smart-case stats unrestricted vimgrep
        word-regexp`,
    },
    sort: {
      flags: "bcCdfghiMmnRrsuVz",
      values: "kSt",
      long: `buffer-size check dictionary-order field-separator general-numeric-sort
        human-numeric-sort ignore-case ignore-leading-blanks ignore-nonprinting key merge month-sort
        numeric-sort parallel random-sort reverse sort stable unique version-sort zero-terminated`,
      // Sort-Object, which PowerShell calls sort.
      words: "-CaseSensitive -Descending -Property -Unique",
      // Windows writes the result to a file with /O, which Git Bash makes of //O.
      operands: (operands) => operands.every((operand) => !/^\/+o[a-z]*$/i.test(operand)),
    },
    uniq: {
      flags: "cdDiuz" + DIGITS,
      values: "fsw",
      long: "all-repeated check-chars count group ignore-case repeated skip-chars skip-fields unique",
      // The second one is a file to write, and a wildcard or a list can stand for two.
      operands: (operands) =>
        operands.length <= 1 && operands.every((operand) => !/[*?[{]/.test(operand)),
    },
    find: {
      // `-7` and `-100k` are values, as in `-mtime -7`.
      flags: "bcwkMG" + DIGITS,
      words: `-H -L -P -a -amin -and -anewer -atime -cmin -cnewer -ctime -daystart -depth -empty
        -executable -false -follow -group -gid -iname -inum -ipath -iregex -links -ls -maxdepth
        -mindepth -mmin -mount -mtime -name -newer -newerct -newermt -nogroup -noleaf -not -nouser
        -o -or -path -perm -print -print0 -printf -prune -quit -readable -regex -regextype -samefile
        -size -true -type -uid -user -wholename -writable -xdev -xtype`,
    },
    tree: {
      // -L, -P and -I take the next word, and what follows them in their own is one more option.
      flags: "aCdDfFhiIJLnNpPqrstuv" + DIGITS,
      long: "dirsfirst du filesfirst filelimit gitignore noreport prune",
    },
    less: { flags: "eEFgGiIJmMnNqQrRsSX", operands: pagerOperands },
    more: { flags: "cdflpsu" + DIGITS, operands: pagerOperands },
    file: {
      flags: "bhikLnNr",
      long: "brief dereference extension keep-going mime mime-encoding mime-type no-dereference",
    },
    date: {
      flags: "uR",
      values: "I",
      long: "date iso-8601 reference rfc-3339 rfc-email universal utc",
      // Any other word sets the clock.
      operands: (operands) =>
        operands.every((operand) => operand.startsWith("+") || /^\/t$/i.test(operand)),
    },
    // Bash puts the text in a variable with -v, which can be PATH.
    printf: { flags: "" },
  }).map(([program, options]) => [program, optionList(options)]),
);

const DIFF_LONG = `abbrev binary cached check color color-words compact-summary diff-algorithm
  diff-filter dirstat exit-code find-copies find-copies-harder find-renames full-index
  function-context histogram ignore-all-space ignore-blank-lines ignore-cr-at-eol
  ignore-space-at-eol ignore-space-change inter-hunk-context merge-base minimal name-only
  name-status no-color no-ext-diff no-patch no-prefix no-renames no-textconv numstat patch
  patch-with-stat patience pickaxe-all pickaxe-regex quiet raw relative shortstat staged stat
  summary text unified word-diff word-diff-regex`;
const LOG_LONG = `${DIFF_LONG} abbrev-commit after all all-match ancestry-path author before boundary
  branches cherry cherry-mark cherry-pick children committer date date-order decorate
  decorate-refs decorate-refs-exclude extended-regexp first-parent fixed-strings follow format
  full-history glob graph grep invert-grep left-only left-right max-count max-parents merges
  min-parents no-abbrev-commit no-decorate no-graph no-merges no-notes no-walk oneline parents
  perl-regexp pretty regexp-ignore-case remotes reverse right-only simplify-by-decoration since
  skip source tags topo-order until`;
const DIFF: HarmlessOptions = {
  flags: "abcDmpqrRstuwWz" + DIGITS,
  values: "BCGlMSUX",
  long: DIFF_LONG,
};
const LOG: HarmlessOptions = {
  flags: "abcDEFgimpPqrRstuwWz" + DIGITS,
  values: "BCGlLMnSUX",
  long: LOG_LONG,
};

/** Behind the subcommand. `-c` and `-C` in front of it are the configuration and the folder. */
const GIT_SUBCOMMANDS = new Map<string, OptionList>(
  Object.entries<HarmlessOptions>({
    status: {
      flags: "bsvz",
      values: "Mu",
      long: `ahead-behind branch column find-renames ignore-submodules ignored long no-ahead-behind
        no-column no-renames null porcelain renames short show-stash untracked-files verbose`,
    },
    diff: DIFF,
    log: LOG,
    show: LOG,
    "rev-parse": {
      flags: "q",
      long: `abbrev-ref absolute-git-dir all branches git-common-dir git-dir git-path
        is-bare-repository is-inside-git-dir is-inside-work-tree is-shallow-repository path-format
        quiet remotes short show-cdup show-object-format show-prefix show-toplevel
        show-superproject-working-tree symbolic symbolic-full-name tags verify`,
    },
    "ls-files": {
      flags: "cdfikmostuvz",
      values: "xX",
      long: `abbrev cached deduplicate deleted directory eol error-unmatch exclude exclude-from
        exclude-standard format full-name ignored killed modified no-empty-directory others stage
        unmerged`,
    },
    blame: {
      flags: "bceflnpstw",
      values: "CLM",
      long: `abbrev color-by-age color-lines date diff-algorithm first-parent ignore-rev
        ignore-revs-file line-porcelain porcelain root show-email show-name show-number since`,
    },
    grep: {
      flags: "acEFGhHiIlLnopPqrvwWz" + DIGITS,
      values: "ABCefm",
      long: `after-context all-match and basic-regexp before-context break cached color column
        context count exclude-standard extended-regexp files-with-matches files-without-match
        fixed-strings full-name function-context heading ignore-case invert-match line-number
        max-count max-depth name-only no-color no-exclude-standard no-index no-recursive not null
        only-matching or perl-regexp quiet recursive show-function text threads untracked
        word-regexp`,
    },
    describe: {
      flags: "",
      long: `abbrev all always candidates contains dirty exact-match exclude first-parent long match
        tags`,
    },
    shortlog: {
      flags: "cens" + DIGITS,
      values: "w",
      long: `after all author before branches committer email format group max-count merges
        no-merges numbered remotes since summary tags until`,
    },
  }).map(([subcommand, options]) => [subcommand, optionList(options)]),
);
const GIT_GLOBAL = names(
  "-P --literal-pathspecs --no-optional-locks --no-pager --no-replace-objects",
);

/** Programs that take their words as they come, on Windows too. */
const TAKES_WORDS_AS_THEY_COME = new Set(["git", "rg", "grep", "printf"]);
/** The words with which find starts a program, deletes or writes. */
const FIND_ACTIONS = "-delete -exec -execdir -fls -fprint -fprint0 -fprintf -ok -okdir";

/**
 * Whether this is known to read and print and nothing else. `program` is its bare name in lower case,
 * `root` the folder it runs in and `shell` the one that reads the line, if that is known.
 */
export function isReadOnlyProgram(
  program: string,
  args: readonly string[],
  root: string | null,
  shell?: Shell,
): boolean {
  if (READS_WITH_ANY_OPTION.has(program)) return !args.some((arg) => SETS_VARIABLE.test(arg));
  if (program === "git") return isReadOnlyGit(args, root, shell);
  const options = PROGRAMS.get(program);
  if (options === undefined || !areHarmless(args, options, shell)) return false;
  return (
    shell === "posix" ||
    TAKES_WORDS_AS_THEY_COME.has(program) ||
    !possibleWords(args, shell).some((word) => canBecomeOption(program, word))
  );
}

/**
 * Started from another shell than bash, the programs of Git for Windows replace wildcards, lists in
 * braces and `@file` themselves, and PowerShell hands these over without their quotes. A file can
 * have the name of an option, and `@file` stands for the options in it.
 */
function canBecomeOption(program: string, word: string): boolean {
  if (program === "find" && /^[*?][^[{]*$/.test(word)) {
    return word.split(/[*?]+/).every((piece) => FIND_ACTIONS.includes(piece));
  }
  return /^(?:[@*?[]|\{.*,)/s.test(word);
}

function isReadOnlyGit(args: readonly string[], root: string | null, shell: Shell): boolean {
  let at = 0;
  while (args[at]?.startsWith("-") === true) {
    // The folder it is in anyway: the configuration of another one can name a program.
    const isSameFolder =
      args[at] === "-C" && root !== null && relativeToRoot(args[at + 1] ?? "", root) === null;
    if (!isSameFolder && !GIT_GLOBAL.has(args[at] ?? "")) return false;
    at += isSameFolder ? 2 : 1;
  }
  const options = GIT_SUBCOMMANDS.get(args[at] ?? "");
  return options !== undefined && areHarmless(args.slice(at + 1), options, shell);
}

/** The words that a program may find in its arguments. */
function possibleWords(args: readonly string[], shell: Shell): readonly string[] {
  // PowerShell 5 passes a quote inside a word on as it is, and the program then splits the line in
  // its own way: '"' ' --pre=x ' reaches rg as an option.
  const [quote, gap] = shell === "posix" ? [/"/, /[\s"]+/] : [/["']/, /[\s"']+/];
  const words = args.some((arg) => quote.test(arg))
    ? args.flatMap((arg) => [arg, ...arg.split(gap).filter(Boolean)])
    : args;
  // PowerShell takes a comma for a list and can pass on its items one by one: `a,--pre=x , b`.
  return shell === "posix"
    ? words
    : words.flatMap((word) => (word.includes(",") ? [word, ...word.split(",")] : word));
}

function areHarmless(args: readonly string[], options: OptionList, shell: Shell): boolean {
  // Bash reads `\-\-pre` as `--pre`.
  const words = possibleWords(args, shell).map((word) => word.replace(/^\\+(?=[-+])/, ""));
  if (!words.every((word) => isHarmless(word, options))) return false;
  return options.operands?.(words.filter((word) => !word.startsWith("-"))) ?? true;
}

/** `--` does not end the options here, since it can be the value of the option before it. */
function isHarmless(word: string, { flags, values, long, words }: OptionList): boolean {
  // A variable can hold an option, and without quotes a shell makes several words of it.
  if (/\$[\w{@*!$^?#-]/.test(word)) return false;
  if (!word.startsWith("-") || word === "-" || word === "--" || words.has(word)) return true;
  if (word.startsWith("--")) return long.has(/^--([^=]*)/.exec(word)?.[1] ?? "");
  for (const letter of word.slice(1)) {
    if (values.includes(letter)) return true;
    if (!flags.includes(letter)) return false;
  }
  return true;
}
