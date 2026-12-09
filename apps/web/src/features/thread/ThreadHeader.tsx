import type { PermissionMode, ProviderEntry } from "@chorus/core";

import { modeSentence } from "./permissionModes";
import { Voice } from "./Voice";

/** The thread's title, with who is working, how freely, and on which branch. */
export function ThreadHeader({
  title,
  provider,
  modelLabel,
  mode,
  branch,
}: {
  title: string;
  provider: ProviderEntry | undefined;
  modelLabel: string;
  mode: PermissionMode;
  /** The worktree's branch; absent when the thread works in the project checkout. */
  branch: string | null;
}) {
  const agent = provider === undefined ? modelLabel : `${provider.profile.label} ${modelLabel}`;
  return (
    <header className="thread__head">
      <h1 className="thread__title">{title}</h1>
      <div className="thread__meta">
        <span className="thread-chip">
          {provider !== undefined && <Voice profile={provider.profile} size={18} />}
          {agent}
        </span>
        <span className="thread-chip">{modeSentence(mode)}</span>
        {branch !== null && <span className="thread-chip thread-chip--mono">{branch}</span>}
      </div>
    </header>
  );
}
