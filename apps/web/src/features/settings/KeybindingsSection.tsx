import type { Preferences } from "@chorus/core";
import { useEffect, useState } from "react";

import {
  bindingConflicts,
  chordFromKeyboardEvent,
  chordLabel,
  COMMAND_IDS,
  DEFAULT_KEYBINDINGS,
  labelForCommand,
  nextKeybindings,
  type KeybindingCommandId,
} from "@/lib/keybindings";
import { Button } from "@/ui/controls/Button";
import { Kbd } from "@/ui/controls/Kbd";
import { Icon } from "@/ui/icons/Icon";

import "./Keybindings.css";

/**
 * Every command with its `when` clause, current chord, a capture button, and the
 * duplicate warning. Each change persists the whole `keybindings` record.
 */
export function KeybindingsSection({
  preferences,
  busy,
  onSave,
}: {
  preferences: Preferences;
  busy: boolean;
  onSave(changes: Partial<Preferences>, failure: string): Promise<boolean>;
}) {
  const [recording, setRecording] = useState<KeybindingCommandId | null>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  const conflicts = bindingConflicts(preferences.keybindings);

  useEffect(() => {
    if (recording === null) return;
    const commandId = recording;
    function capture(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        setPressed(null);
        return;
      }
      const chord = chordFromKeyboardEvent({
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
      });
      if (chord === null) {
        setPressed(event.key);
        return;
      }
      setRecording(null);
      setPressed(null);
      void onSave(
        { keybindings: nextKeybindings(preferences.keybindings, commandId, chord) },
        "Could not save the shortcut",
      );
    }
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [recording, onSave, preferences.keybindings]);

  function commit(commandId: KeybindingCommandId, chord: string | null | undefined) {
    return onSave(
      { keybindings: nextKeybindings(preferences.keybindings, commandId, chord) },
      chord === undefined ? "Could not reset the shortcut" : "Could not save the shortcut",
    );
  }

  return (
    <div className="keys-table">
      <p className="muted keys-table__hint">
        Press a chord to rebind it, Escape cancels capture, and Reset returns the shipped chord.
        Unbinding a command leaves its key free for another command.
      </p>
      {conflicts.length > 0 && (
        <div className="notice notice--warning" role="alert">
          <Icon name="alert-triangle" />
          <p>
            {conflicts
              .map(
                (conflict) =>
                  `${chordLabel(conflict.chord)} is bound to ${conflict.commandIds
                    .map(labelForCommand)
                    .join(" and ")}.`,
              )
              .join(" ")}
          </p>
        </div>
      )}
      <table className="keys" aria-label="Keybindings">
        <thead>
          <tr>
            <th scope="col">Command</th>
            <th scope="col">When</th>
            <th scope="col">Shortcut</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {COMMAND_IDS.map((commandId) => {
            const definition = DEFAULT_KEYBINDINGS[commandId];
            const custom = Object.prototype.hasOwnProperty.call(preferences.keybindings, commandId);
            const isRecording = recording === commandId;
            const conflict = conflicts.some((entry) => entry.commandIds.includes(commandId));
            const chord = currentChord(commandId, preferences.keybindings, custom);
            return (
              <tr key={commandId} data-conflict={conflict ? "true" : undefined}>
                <th scope="row">
                  <span className="keys__label">{definition.label}</span>
                  {custom && <span className="keys__badge">Custom</span>}
                </th>
                <td>
                  <code className="keys__when">{definition.when || "Always"}</code>
                </td>
                <td>
                  {isRecording ? (
                    <output className="faint">{pressed ?? "Press keys…"}</output>
                  ) : chord === null ? (
                    <span className="faint">Unbound</span>
                  ) : (
                    <Kbd keys={chord} />
                  )}
                </td>
                <td className="keys__actions">
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Record shortcut for ${definition.label}`}
                    aria-pressed={isRecording}
                    onClick={() => {
                      setPressed(null);
                      setRecording(isRecording ? null : commandId);
                    }}
                  >
                    Record shortcut
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Unbind ${definition.label}`}
                    onClick={() => void commit(commandId, null)}
                  >
                    Unbind
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy || !custom}
                    aria-label={`Reset ${definition.label}`}
                    onClick={() => void commit(commandId, undefined)}
                  >
                    Reset
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function currentChord(
  commandId: KeybindingCommandId,
  keybindings: Readonly<Record<string, string | null>>,
  custom: boolean,
): string | null {
  if (custom) return keybindings[commandId] ?? null;
  const chord = DEFAULT_KEYBINDINGS[commandId].default;
  return typeof chord === "function" ? chord() : chord;
}
