import type { ProviderSession, Thread } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

/**
 * Gives a new session the mode its thread was switched to while it was opening. The live switch
 * found no session to tell then, and a device without write access is let through on the thread's
 * mode alone, so the session must not stay above it.
 */
export async function applyModeSetWhileOpening(
  store: Pick<Store, "getThread">,
  opened: Thread,
  session: ProviderSession,
): Promise<void> {
  const mode = store.getThread(opened.id)?.mode;
  // Full access can only be had from the start; the next message opens a session that has it.
  if (mode === undefined || mode === opened.mode || mode === "full") return;
  // A session that cannot switch is reopened for the next message: its mode is pinned.
  if (session.capabilities.supportsModeSwitch) await session.setMode(mode);
}
