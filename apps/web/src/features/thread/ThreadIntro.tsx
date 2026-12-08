import type { PermissionMode } from "@chorus/core";

import { Icon } from "@/ui/icons/Icon";

import { modeHint, modeLabel } from "./permissionModes";

const PROJECT_PROMPTS = [
  "Explain how this project is organized and where a newcomer should start reading.",
  "Run the tests and fix the first failure you find.",
  "Review the uncommitted changes and point out anything risky.",
];

const SCRATCH_PROMPTS = [
  "Write a small script that renames photos by the date they were taken.",
  "Explain the difference between a process and a thread, with a short example.",
  "Draft a README outline for a command-line tool.",
];

/**
 * An empty thread says who will do the work, where, and how much it may do on its own, then
 * offers a few starting prompts. Picking one only fills the composer.
 */
export function ThreadIntro({
  agent,
  projectName,
  mode,
  onPick,
}: {
  agent: string | null;
  /** Null for a scratch thread. */
  projectName: string | null;
  mode: PermissionMode;
  onPick(prompt: string): void;
}) {
  const where = projectName ?? "a scratch folder";
  const prompts = projectName === null ? SCRATCH_PROMPTS : PROJECT_PROMPTS;
  return (
    <div className="thread-intro">
      <span className="thread-intro__icon" aria-hidden="true">
        <Icon name="thread" size="lg" />
      </span>
      <h2 className="thread-intro__title">Start the conversation</h2>
      <p className="thread-intro__lede">
        {agent ?? "The agent"} works in <strong>{where}</strong>.{" "}
        <strong>{modeLabel(mode)} mode:</strong> {modeHint(mode)}
      </p>
      <div className="thread-intro__prompts" role="group" aria-label="Example prompts">
        {prompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            className="btn thread-intro__prompt"
            onClick={() => onPick(prompt)}
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}
