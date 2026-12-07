import { usePreferences } from "@/features/sync/usePreferences";
import {
  bindingForCommand,
  DEFAULT_KEYBINDINGS,
  evaluateWhen,
  keybindingContext,
  type KeybindingCommandId,
} from "@/lib/keybindings";

import { useShortcut } from "./useShortcut";

interface CommandShortcutOptions {
  /** Also fires inside text controls and while a modal is open. */
  global?: boolean;
  blockWhileBusy?: boolean;
  allowInEmptyInput?: boolean;
  enabled?: boolean;
}

/**
 * Binds a catalog command through the person's keybindings: an absent preference
 * keeps the shipped chord, `null` leaves the command unbound, and the command's
 * `when` clause is re-evaluated on every key press.
 */
export function useCommandShortcut(
  commandId: KeybindingCommandId,
  handler: () => void,
  options: CommandShortcutOptions = {},
) {
  const { preferences } = usePreferences();
  const chord = bindingForCommand(commandId, preferences.keybindings);
  const when = DEFAULT_KEYBINDINGS[commandId].when;
  useShortcut(
    chord ?? "",
    () => {
      if (!evaluateWhen(when, keybindingContext())) return;
      handler();
    },
    {
      global: options.global,
      blockWhileBusy: options.blockWhileBusy,
      allowInEmptyInput: options.allowInEmptyInput,
      enabled: (options.enabled ?? true) && chord !== null,
    },
  );
}
