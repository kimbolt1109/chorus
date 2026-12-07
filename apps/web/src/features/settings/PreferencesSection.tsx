import type {
  AnnouncementMode,
  PermissionMode,
  Preferences,
  ProviderEntry,
  ToolDisplayMode,
} from "@chorus/core";
import { useTheme, type ThemePreference } from "@/features/theme/useTheme";
import { platformModifier } from "@/lib/keyboard";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";

import { NumberSetting } from "./NumberSetting";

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

const TOOL_DISPLAY: readonly { value: ToolDisplayMode; label: string }[] = [
  { value: "all", label: "Show all" },
  { value: "hide_successful", label: "Hide successful" },
  { value: "hide_all", label: "Hide all" },
  { value: "zen", label: "Zen" },
];

const ANNOUNCEMENTS: readonly { value: AnnouncementMode; label: string }[] = [
  { value: "status", label: "Status only" },
  { value: "status_and_messages", label: "Status and messages" },
  { value: "everything", label: "Everything" },
];

/** Preferences panel: theme, streaming, send key, defaults, and the workspace surfaces. */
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

      <div className="pref pref--select">
        <Select
          label="Tool-call display"
          disabled={busy}
          value={preferences.toolDisplay}
          onChange={(event) =>
            void onSave(
              { toolDisplay: event.target.value as ToolDisplayMode },
              "Could not save the tool display mode",
            )
          }
        >
          {TOOL_DISPLAY.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>

        <Select
          label="Screen-reader announcements"
          disabled={busy}
          value={preferences.announcements}
          onChange={(event) =>
            void onSave(
              { announcements: event.target.value as AnnouncementMode },
              "Could not save the announcement mode",
            )
          }
        >
          {ANNOUNCEMENTS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>

      <div className="pref pref--select">
        <Select
          label="Default diff layout"
          disabled={busy}
          value={preferences.diffLayout}
          onChange={(event) =>
            void onSave(
              { diffLayout: event.target.value === "split" ? "split" : "unified" },
              "Could not save the diff layout",
            )
          }
        >
          <option value="unified">Unified</option>
          <option value="split">Split</option>
        </Select>

        <NumberSetting
          label="Panel animation (ms)"
          min={0}
          max={400}
          value={preferences.panelMotionMs}
          busy={busy}
          onCommit={(panelMotionMs) =>
            onSave({ panelMotionMs }, "Could not save the panel animation")
          }
        />
      </div>

      <div className="pref pref--select">
        <NumberSetting
          label="Auto-settle days"
          min={0}
          max={365}
          value={preferences.autoSettleDays}
          busy={busy}
          onCommit={(autoSettleDays) =>
            onSave({ autoSettleDays }, "Could not save the auto-settle days")
          }
        />

        <NumberSetting
          label="Usage retention days"
          min={1}
          max={365}
          value={preferences.usageRetentionDays}
          busy={busy}
          onCommit={(usageRetentionDays) =>
            onSave({ usageRetentionDays }, "Could not save the usage retention")
          }
        />
      </div>

      <div className="pref pref--single">
        <Switch
          label="Window title status prefix"
          description="Prefix the window title with [Working] or [Needs approval] while a thread needs attention."
          checked={preferences.windowTitlePrefix}
          disabled={busy}
          onChange={(windowTitlePrefix) =>
            void onSave({ windowTitlePrefix }, "Could not save the window title prefix")
          }
        />
      </div>

      <div className="pref pref--single">
        <Switch
          label="Hide whitespace changes"
          description="Collapse whitespace-only lines in diffs by default."
          checked={preferences.diffHideWhitespace}
          disabled={busy}
          onChange={(diffHideWhitespace) =>
            void onSave({ diffHideWhitespace }, "Could not save the whitespace setting")
          }
        />
      </div>

      <div className="pref pref--single">
        <Switch
          label="Colorblind diff palette"
          description="Recolour added lines blue and removed lines amber instead of green and red."
          checked={preferences.colorblindDiff}
          disabled={busy}
          onChange={(colorblindDiff) =>
            void onSave({ colorblindDiff }, "Could not save the diff palette")
          }
        />
      </div>

      <div className="pref pref--single">
        <Switch
          label="Keep threads with a PR"
          description="Do not auto-settle a thread while its pull request is still open."
          checked={preferences.keepThreadsWithPr}
          disabled={busy}
          onChange={(keepThreadsWithPr) =>
            void onSave({ keepThreadsWithPr }, "Could not save the pull request setting")
          }
        />
      </div>

      <div className="pref pref--single">
        <Switch
          label="Working section"
          description="Group running turns under Working at the top of the sidebar."
          checked={preferences.workingSection}
          disabled={busy}
          onChange={(workingSection) =>
            void onSave({ workingSection }, "Could not save the sidebar section")
          }
        />
      </div>

      <div className="pref pref--single">
        <Switch
          label="Boring sidebar"
          description="Hide pinned and working sections so the sidebar lists only projects."
          checked={preferences.boringSidebar}
          disabled={busy}
          onChange={(boringSidebar) =>
            void onSave({ boringSidebar }, "Could not save the sidebar layout")
          }
        />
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
