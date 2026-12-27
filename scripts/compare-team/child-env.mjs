import { delimiter } from "node:path";

import { GIT_PLACE_VARIABLES } from "./git-trees.mjs";

/** With one of these a tool may bill per token instead of using the owner's plan. */
const KEY_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
];
/** The same ones Uriel keeps from the programs it starts (`CHILD_ENV_EXCLUDED` in config.ts). */
const PROCESS_VARIABLES = [
  "APP_SESSION_TOKEN",
  "APP_SHELL_STDIO",
  "ELECTRON_RUN_AS_NODE",
  "NODE_COMPILE_CACHE",
  "NODEFAULTCURRENTDIRECTORYINEXEPATH",
];
const REMOVED = new Set([...KEY_VARIABLES, ...PROCESS_VARIABLES, ...GIT_PLACE_VARIABLES]);

/**
 * The environment of the agents and the checks. It names neither the experiment nor the projects,
 * which a shell or a package manager would otherwise tell in PWD, OLDPWD or INIT_CWD.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {readonly string[]} hiddenPaths
 */
export function childEnv(env, hiddenPaths) {
  const plain = (text) => text.replace(/[\\/]+/g, "/").toLowerCase();
  const hidden = hiddenPaths.map(plain);
  const tells = (text) => hidden.some((path) => plain(text).includes(path));
  const kept = {};
  for (const [name, value] of Object.entries(env)) {
    const upper = name.toUpperCase();
    if (value === undefined || REMOVED.has(upper)) continue;
    if (upper === "PATH") {
      kept[name] = value
        .split(delimiter)
        .filter((entry) => !tells(entry))
        .join(delimiter);
    } else if (!tells(value)) kept[name] = value;
  }
  return kept;
}
