import { TERMINAL_JOIN_LABEL, TERMINAL_JOIN_RISK, type Preferences } from "@chorus/core";

import { Switch } from "@/ui/controls/Switch";

/** Whether a second `uriel` may use this server. A paired device may not change it. */
export function TerminalJoinSetting({
  preferences,
  busy,
  onSave,
}: {
  preferences: Preferences;
  busy: boolean;
  onSave(changes: Partial<Preferences>, failure: string): Promise<boolean>;
}) {
  return (
    <div className="pref pref--single">
      <Switch
        label={TERMINAL_JOIN_LABEL}
        description={TERMINAL_JOIN_RISK}
        checked={preferences.terminalJoin}
        disabled={busy}
        onChange={(terminalJoin) =>
          void onSave({ terminalJoin }, "Could not change whether a terminal may join")
        }
      />
    </div>
  );
}
