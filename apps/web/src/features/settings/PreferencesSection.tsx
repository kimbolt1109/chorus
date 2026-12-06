import type { PermissionMode, Preferences, ProviderEntry } from "@chorus/core";

import { useTheme, type ThemePreference } from "@/features/theme/useTheme";
import { platformModifier } from "@/lib/keyboard";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";

const MODES: readonly { value: PermissionMode; label: string }[] = [
  { value: "plan", label: "Plan" },
  { value: "ask", label: "Ask" },
  { value: "edits", label: "Edits" },
  { value: "auto", label: "Auto" },
  { value: "full", label: "Full" },
];

const THEMES: readonly { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

/** Preferences panel: live theme switcher, streaming mode, send key, default provider/mode, notifications. */
export function PreferencesSection({
  preferences,
  providers,
  busy,
  onSave,
}: {
  preferences: Preferences;
  providers: readonly ProviderEntry[];
  busy: boolean;
  onSave(changes: Partial<Preferences>, failure: string): Promise<boolean>;
}) {
  const { setThemePreference } = useTheme();
  const modLabel = platformModifier() === "Meta" ? "Cmd+Enter" : "Ctrl+Enter";

  function handleTheme(next: ThemePreference) {
    setThemePreference(next);
    void onSave({ theme: next }, "Could not save the theme");
  }

  return (
    <div className="prefs">
      <div className="pref">
        <div className="setting__text">
          <div className="setting__label" id="pref-theme-label">
            Theme
          </div>
          <div className="setting__help">
            System follows your OS appearance. Switching updates the interface immediately.
          </div>
        </div>
        <div className="seg" role="group" aria-labelledby="pref-theme-label">
          {THEMES.map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={busy}
              aria-pressed={preferences.theme === option.value}
              onClick={() => handleTheme(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="pref">
        <div className="setting__text">
          <div className="setting__label" id="pref-streaming-label">
            Streaming mode
          </div>
          <div className="setting__help">
            Paragraph reveals text at markdown boundaries; On turn completion waits until finished.
          </div>
        </div>
        <div className="seg" role="group" aria-labelledby="pref-streaming-label">
          <button
            type="button"
            disabled={busy}
            aria-pressed={preferences.streaming === "paragraph"}
            onClick={() => void onSave({ streaming: "paragraph" }, "Could not save streaming mode")}
          >
            Paragraph
          </button>
          <button
            type="button"
            disabled={busy}
            aria-pressed={preferences.streaming === "turn"}
            onClick={() => void onSave({ streaming: "turn" }, "Could not save streaming mode")}
          >
            On turn completion
          </button>
        </div>
      </div>

      <div className="pref">
        <div className="setting__text">
          <div className="setting__label" id="pref-send-label">
            Send key
          </div>
          <div className="setting__help">
            The other shortcut inserts a new line in the composer.
          </div>
        </div>
        <div className="seg" role="group" aria-labelledby="pref-send-label">
          <button
            type="button"
            disabled={busy}
            aria-pressed={preferences.sendKey === "enter"}
            onClick={() => void onSave({ sendKey: "enter" }, "Could not save send key")}
          >
            Enter
          </button>
          <button
            type="button"
            disabled={busy}
            aria-pressed={preferences.sendKey === "mod-enter"}
            onClick={() => void onSave({ sendKey: "mod-enter" }, "Could not save send key")}
          >
            {modLabel}
          </button>
        </div>
      </div>

      <div className="pref pref--select">
        <Select
          label="Default provider"
          disabled={busy}
          value={preferences.defaultProfileId ?? ""}
          onChange={(event) =>
            void onSave(
              { defaultProfileId: event.target.value === "" ? null : event.target.value },
              "Could not save default provider",
            )
          }
        >
          <option value="">Automatic (first available)</option>
          {providers.map((entry) => (
            <option key={entry.profile.id} value={entry.profile.id}>
              {entry.profile.label}
            </option>
          ))}
        </Select>

        <Select
          label="Default permission mode"
          disabled={busy}
          value={preferences.defaultMode}
          onChange={(event) =>
            void onSave(
              { defaultMode: event.target.value as PermissionMode },
              "Could not save default permission mode",
            )
          }
        >
          {MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {mode.label}
            </option>
          ))}
        </Select>
      </div>

      <div className="pref pref--single">
        <Switch
          label="Notifications"
          description="Notify when a turn needs an approval or a team run reaches a gate."
          checked={preferences.notifications}
          disabled={busy}
          onChange={(notifications) =>
            void onSave({ notifications }, "Could not save notifications")
          }
        />
      </div>
    </div>
  );
}
