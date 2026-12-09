import type { ShellSnapshot } from "@chorus/core";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { Link } from "@/features/routing/Link";
import { navigate } from "@/features/routing/routes";
import { RailIcon } from "@/features/shell/RailIcon";
import { GroupVoice, Voice } from "@/features/shell/Voice";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { buildModelOptions, modelDisplayName } from "@/features/thread/composerMenus";
import { platformModifier } from "@/lib/keyboard";
import { ariaKeyShortcuts } from "@/lib/keybindings";

import {
  TODAY_MODES,
  defaultModelChoice,
  resolveProject,
  soloPermissionMode,
  type ModelChoice,
  type TodayMode,
} from "./todayComposerModel";
import { groupRows, groupSub, pickGroupRow } from "./todayGroups";
import { councilRequest, soloRequest, teamRequest } from "./todayRequests";
import { TodayPicker, type PickerOption } from "./TodayPicker";
import "./TodayComposer.css";

const MIN_HEIGHT = 48;
const MAX_HEIGHT = 240;
/** The "Scratch" row of the project picker; a project id is never empty. */
const SCRATCH = "";

/**
 * Today's one composer: write the request, choose how it runs (Solo, Council or Team), what runs
 * it and where, and Send starts it and opens it. There is no dialog; the New thread dialog stays
 * one click away under "More options" for a worktree or a branch.
 */
export function TodayComposer({
  shell,
  newThread,
  newThreadShortcut,
}: {
  shell: ShellSnapshot;
  newThread(): void;
  newThreadShortcut: string;
}) {
  const { client } = useRpc();
  const { preferences } = usePreferences();
  const input = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  const [mode, setMode] = useState<TodayMode>("solo");
  const [text, setText] = useState("");
  const [modelChoice, setModelChoice] = useState<ModelChoice | null>(null);
  const [groupChoice, setGroupChoice] = useState<string | null>(null);
  const [projectChoice, setProjectChoice] = useState<string | null | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { providers, projects } = shell;
  const project = resolveProject(projects, projectChoice, mode);
  const choice =
    modelChoice ?? defaultModelChoice(providers, project, preferences.defaultProfileId);
  const entry = providers.find(({ profile }) => profile.id === choice?.profileId);
  const permission = soloPermissionMode(entry, project, preferences.defaultMode);
  const grouped = mode === "solo" ? null : mode;
  const rows = useMemo(
    () => (grouped === null ? [] : groupRows(preferences.groups, grouped, providers)),
    [grouped, preferences.groups, providers],
  );
  const row = pickGroupRow(rows, preferences.defaultGroupId, groupChoice);
  const noGroups = grouped !== null && preferences.groups.length === 0;
  const modelOptions = useMemo(() => buildModelOptions(providers), [providers]);

  const blocker = sendBlocker();
  const body = text.trim();
  const canSend = body !== "" && blocker === null && !sending;
  const sendKey = preferences.sendKey;
  const sendShortcut =
    sendKey === "mod-enter"
      ? platformModifier() === "Meta"
        ? "Meta+Enter"
        : "Control+Enter"
      : "Enter";

  useEffect(() => {
    const element = input.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = Math.min(Math.max(element.scrollHeight, MIN_HEIGHT), MAX_HEIGHT) + "px";
  }, [text]);

  function sendBlocker(): string | null {
    if (mode === "solo") {
      return choice === null || permission === undefined
        ? "Turn on a tool in Settings to start a thread."
        : null;
    }
    if (mode === "team" && project === null) return "A team run needs a project. Add one first.";
    if (!noGroups && row === undefined) {
      return `No saved group can run a ${mode} right now. Open the group list to see why.`;
    }
    return null;
  }

  async function send() {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      if (mode === "solo") {
        if (choice === null || permission === undefined) return;
        const thread = await client.call(
          "threads.create",
          soloRequest({ text, project, choice, mode: permission }),
        );
        navigate("/t/" + encodeURIComponent(thread.id));
      } else if (mode === "council") {
        const council = await client.call(
          "councils.start",
          councilRequest({ text, project, group: row?.group }),
        );
        navigate("/council/" + encodeURIComponent(council.id));
      } else {
        if (project === null) return;
        const run = await client.call(
          "teams.create",
          teamRequest({ text, project, group: row?.group }),
        );
        navigate("/team/" + encodeURIComponent(run.id));
      }
      setText("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not start. Try again.");
    } finally {
      setSending(false);
      input.current?.focus();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.key !== "Enter") return;
    const modPressed = platformModifier() === "Meta" ? event.metaKey : event.ctrlKey;
    const sends =
      sendKey === "mod-enter"
        ? modPressed
        : !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
    if (!sends) return;
    event.preventDefault();
    void send();
  }

  const modeOptions: PickerOption[] = TODAY_MODES.map(({ id, label, hint }) => ({
    id,
    title: label,
    sub: hint,
  }));
  const projectOptions: PickerOption[] = [
    {
      id: SCRATCH,
      title: "Scratch",
      sub: mode === "team" ? "A team run needs a project." : "A temporary folder, no project",
      disabled: mode === "team",
    },
    ...projects.map(({ id, name, path }) => ({ id, title: name, sub: path })),
  ];
  const modelPickerOptions: PickerOption[] = modelOptions.map((option) => {
    const owner = providers.find(({ profile }) => profile.id === option.profileId);
    return {
      id: option.id,
      title: option.label,
      sub: option.detail,
      mark: owner === undefined ? undefined : <Voice profile={owner.profile} size={18} />,
    };
  });
  const selectedModelId = modelOptions.find(
    (option) =>
      option.profileId === choice?.profileId &&
      option.model.model === choice.model.model &&
      option.model.effort === choice.model.effort,
  )?.id;
  const groupOptions: PickerOption[] = rows.map((entryRow) => ({
    id: entryRow.group.id,
    title: entryRow.group.name,
    sub: grouped === null ? undefined : groupSub(entryRow, grouped, providers),
    disabled: !entryRow.ready,
    mark: <GroupVoice icon={grouped === "team" ? "team" : "council"} size={18} />,
  }));
  const modeLabel = TODAY_MODES.find(({ id }) => id === mode)?.label ?? "Solo";
  const projectName = project?.name ?? "Scratch";

  return (
    <div className="today-composer today-card">
      <textarea
        ref={input}
        className="today-composer__input"
        aria-label="What do you want done?"
        aria-describedby={blocker === null && !noGroups ? undefined : noteId}
        placeholder="Describe a task, ask a question, or set a goal for a team"
        rows={1}
        value={text}
        disabled={sending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="today-composer__row">
        <TodayPicker
          label="Mode"
          valueName={modeLabel}
          selectedId={mode}
          options={modeOptions}
          onSelect={(id) => {
            setMode(id === "council" || id === "team" ? id : "solo");
            setError(null);
          }}
        >
          {modeLabel}
        </TodayPicker>
        {grouped === null ? (
          <TodayPicker
            label="Model"
            valueName={choice === null ? "none" : modelDisplayName(entry, choice.model.model)}
            selectedId={selectedModelId ?? null}
            options={modelPickerOptions}
            emptyText="No tool lists a model yet."
            onSelect={(id) => {
              const picked = modelOptions.find((option) => option.id === id);
              if (picked !== undefined) {
                setModelChoice({ profileId: picked.profileId, model: picked.model });
              }
            }}
          >
            {entry !== undefined && <Voice profile={entry.profile} size={18} />}
            {choice === null ? "No model" : modelDisplayName(entry, choice.model.model)}
            {choice?.model.effort !== undefined && (
              <span className="today-pill__sub">{choice.model.effort}</span>
            )}
          </TodayPicker>
        ) : (
          <TodayPicker
            label="Group"
            valueName={row?.group.name ?? "none"}
            selectedId={row?.group.id ?? null}
            options={groupOptions}
            emptyText="No group is saved yet."
            onSelect={setGroupChoice}
          >
            <GroupVoice icon={grouped === "team" ? "team" : "council"} size={18} />
            {row?.group.name ?? (noGroups ? "No group" : "No group is ready")}
          </TodayPicker>
        )}
        <TodayPicker
          label="Project"
          valueName={projectName}
          selectedId={project?.id ?? SCRATCH}
          options={projectOptions}
          onSelect={(id) => {
            setProjectChoice(id === SCRATCH ? null : id);
            setModelChoice(null);
          }}
        >
          {"in " + projectName}
        </TodayPicker>
        <Link className="today-icon-btn" href="/timers" aria-label="Send later">
          <RailIcon name="clock" />
        </Link>
        <button
          className="today-icon-btn"
          type="button"
          aria-label="More options (New thread dialog)"
          aria-keyshortcuts={ariaKeyShortcuts(newThreadShortcut)}
          title="More options: a separate worktree, a branch, a title"
          onClick={newThread}
        >
          <RailIcon name="more" />
        </button>
        <span className="today-spacer" />
        <button
          className="today-btn today-btn--primary"
          type="button"
          aria-keyshortcuts={sendShortcut}
          title={`Send (${sendShortcut}), ${sendKey === "mod-enter" ? "Enter" : "Shift+Enter"} for a new line`}
          disabled={!canSend}
          aria-busy={sending || undefined}
          onClick={() => void send()}
        >
          Send
          <RailIcon name="send" small />
        </button>
      </div>
      {error !== null && (
        <p className="today-composer__error" role="alert">
          {error}
        </p>
      )}
      {blocker !== null ? (
        <p className="today-composer__note" id={noteId}>
          {blocker}
        </p>
      ) : (
        noGroups && (
          <p className="today-composer__note" id={noteId}>
            {mode === "team"
              ? "No group is saved yet, so the team defaults apply. "
              : "No group is saved yet, so the models that are available now answer. "}
            <Link href="/settings/groups">Set one up in Settings → Groups</Link>
          </p>
        )
      )}
    </div>
  );
}
