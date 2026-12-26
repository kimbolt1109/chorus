import { createToolRunner, type ToolRunner } from "./gitRunner.js";

export interface ToolRunnerSet {
  git: ToolRunner;
  gh: ToolRunner;
}

export interface ToolRunnerSetDeps {
  env: Record<string, string | undefined>;
  /** Absolute path of git; looked up on PATH when omitted. */
  gitPath?: string;
  /** Absolute path of gh; looked up on PATH when omitted. */
  ghPath?: string;
}

/** gh runs git for push and pull request creation, so both tools must never wait on a prompt. */
const NON_INTERACTIVE_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  LC_ALL: "C",
};
/**
 * `core.fsmonitor` may name a program in the project's own .git/config, which git would run on every
 * status Uriel asks for by itself. Filters named there cannot be switched off as a whole, so git
 * still runs those.
 */
const GIT_BASE_ARGS = [
  "-c",
  "core.quotepath=false",
  "-c",
  "color.ui=false",
  "-c",
  "core.fsmonitor=false",
];

export function createToolRunners(deps: ToolRunnerSetDeps): ToolRunnerSet {
  return {
    git: createToolRunner("git", {
      env: deps.env,
      path: deps.gitPath,
      extraEnv: NON_INTERACTIVE_ENV,
      baseArgs: GIT_BASE_ARGS,
    }),
    gh: createToolRunner("gh", {
      env: deps.env,
      path: deps.ghPath,
      extraEnv: NON_INTERACTIVE_ENV,
    }),
  };
}
