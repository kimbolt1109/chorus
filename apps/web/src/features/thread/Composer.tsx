import {
  describeLightThread,
  isReadOnlyTeamRole,
  lightModeOf,
  type ModelSelection,
  type PermissionMode,
  type RpcParams,
  type RpcResult,
  type Thread,
  whenLightCounts,
} from "@chorus/core";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type Ref,
} from "react";

import { ModelPicker } from "@/features/models/ModelPicker";
import type { PanelTab } from "@/features/panel/Panel";
import { navigate } from "@/features/routing/routes";
import { useCompactLayout } from "@/features/shell/useCompactLayout";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { SendLaterButton } from "@/features/timers/SendLaterButton";
import { isSendKey } from "@/lib/keyboard";
import { describeFailure } from "@/lib/rpc/requestFailure";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Pill } from "@/ui/controls/Pill";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { AttachmentChips, releasePreviews, useComposerAttachments } from "./ComposerAttachments";
import { canStop } from "./canStop";
import {
  formatReferencesForMessage,
  removeComposerReference,
  removeSentReferences,
  useComposerReferences,
} from "./composerDraftBus";
import { ComposerReferences } from "./ComposerReferences";
import {
  buildModelOptions,
  detectComposerTrigger,
  formatContextUsage,
  modelDisplayName,
  SLASH_COMMANDS,
  usageLimitsSummary,
  type SlashCommand,
} from "./composerMenus";
import { ComposerPopover, type PopoverEntry } from "./ComposerPopover";
import {
  canCycleModes,
  modeHint,
  modeLabel,
  modeSentence,
  modeTone,
  nextMode,
} from "./permissionModes";
import {
  messageIdFor,
  removeFromDraft,
  restoreDraft,
  updateDraftFiles,
  useDraftText,
  writeDraftText,
  type DraftFiles,
} from "./threadDrafts";
import { Voice } from "./Voice";
import "./Composer.css";

const MIN_HEIGHT = 48;
const MAX_HEIGHT = 240;

type DeliveryMode = "queue" | "steer" | "interrupt";
type FileSearchEntry = RpcResult<"files.search">[number];

interface Notice {
  text: string;
  /** It is about the next message, so it goes when that one is sent. */
  untilSent?: boolean;
}

function sendLaterRemarks(comments: number, { attachments, uploading }: DraftFiles): string[] {
  const remarks: string[] = [];
  if (comments > 0) {
    remarks.push(`Goes with ${comments} review ${comments === 1 ? "comment" : "comments"}.`);
  }
  if (attachments.length > 0 || uploading > 0) {
    remarks.push("Attached files are not sent later. They stay in the message box.");
  }
  return remarks;
}

export function Composer({
  thread,
  runId,
  textareaRef,
  seed,
  agentsAtWork = false,
  onSent,
  onOpenPanel,
}: {
  thread: Thread;
  /** The run at work, which Stop is meant for. */
  runId?: string;
  /** Focused when the thread opens and when a dialog closes. */
  textareaRef: Ref<HTMLTextAreaElement>;
  /** Replaces the draft whenever a new object arrives (an example prompt was picked). */
  seed?: { text: string } | null;
  /** Agents of the chat may go on after its turn has ended. */
  agentsAtWork?: boolean;
  onSent?(): void;
  onOpenPanel?(tab?: PanelTab): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const { data: shell } = useShell();
  const { preferences } = usePreferences();
  const compact = useCompactLayout();
  const popoverId = useId();
  const draftFiles = useComposerAttachments(thread.id);
  const references = useComposerReferences(thread.id);

  const text = useDraftText(thread.id);
  const setText = (next: string) => writeDraftText(thread.id, next);
  const [caret, setCaret] = useState(0);
  const [sending, setSending] = useState(false);
  const [mode, setMode] = useState<PermissionMode>(thread.mode);
  const [profileId, setProfileId] = useState(thread.profileId);
  const [model, setModel] = useState<ModelSelection>(thread.model);
  const [light, setLight] = useState(thread.light === true);
  const [delivery, setDelivery] = useState<DeliveryMode>("queue");
  const [popoverDismissed, setPopoverDismissed] = useState(false);
  const [activeOption, setActiveOption] = useState(0);
  const [fileResults, setFileResults] = useState<FileSearchEntry[]>([]);
  const [searchingFiles, setSearchingFiles] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUpdateRef = useRef<Promise<boolean> | null>(null);

  const providerEntry = shell?.providers.find((entry) => entry.profile.id === profileId);
  const capabilities = providerEntry?.capabilities;
  const lightMode = lightModeOf(thread, capabilities);
  const reviewSettingsLocked = isReadOnlyTeamRole(thread.team?.role);
  const cycleEnabled = !reviewSettingsLocked && canCycleModes(mode, capabilities);
  const busy = thread.status === "running" || thread.status === "starting";
  // Escape stops only what the chat shows as busy: agents that go on quietly take the button.
  const stoppable = canStop(thread.status);
  const empty =
    text.trim() === "" && draftFiles.attachments.length === 0 && references.length === 0;
  const modelOptions = useMemo(() => buildModelOptions(shell?.providers), [shell?.providers]);
  const trigger = useMemo(() => detectComposerTrigger(text, caret), [text, caret]);
  const contextUsage = formatContextUsage(thread.tokens);
  const sendKey = preferences.sendKey;

  useEffect(() => setMode(thread.mode), [thread.mode]);
  useEffect(() => setLight(thread.light === true), [thread.light]);
  useEffect(() => {
    setProfileId(thread.profileId);
    setModel(thread.model);
  }, [thread.profileId, thread.model]);

  useEffect(() => {
    const element = innerRef.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = Math.min(Math.max(element.scrollHeight, MIN_HEIGHT), MAX_HEIGHT) + "px";
  }, [text]);

  useEffect(() => {
    const element = innerRef.current;
    if (compact || element === null) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, [thread.id, compact]);

  // A suggested prompt lands in the draft for editing; it is never sent on the user's behalf.
  useEffect(() => {
    if (seed == null) return;
    setText(seed.text);
    setCaret(seed.text.length);
    const element = innerRef.current;
    element?.focus();
    element?.setSelectionRange(seed.text.length, seed.text.length);
  }, [seed]);

  useEffect(() => {
    setPopoverDismissed(false);
    setActiveOption(0);
  }, [trigger?.kind, trigger?.query]);

  useEffect(() => {
    if (trigger?.kind !== "mention" || popoverDismissed) {
      setFileResults([]);
      setSearchingFiles(false);
      return;
    }
    let cancelled = false;
    setSearchingFiles(true);
    const timer = setTimeout(() => {
      client
        .call("files.search", {
          projectId: thread.projectId,
          threadId: thread.id,
          query: trigger.query,
          limit: 12,
        })
        .then((entries) => {
          if (!cancelled) setFileResults(entries);
        })
        .catch(() => {
          if (!cancelled) setFileResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingFiles(false);
        });
    }, 100);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, popoverDismissed, thread.id, thread.projectId, trigger?.kind, trigger?.query]);

  function queueThreadUpdate(
    patch: RpcParams<"threads.update">["patch"],
    rollback: () => void,
    failureTitle: string,
  ) {
    const previous = pendingUpdateRef.current ?? Promise.resolve(true);
    const nextPromise = previous
      .catch(() => true)
      .then(() =>
        client
          .call("threads.update", { threadId: thread.id, patch })
          .then(() => true)
          .catch((error: unknown) => {
            rollback();
            toast({
              kind: "danger",
              title: failureTitle,
              message: error instanceof Error ? error.message : "Try again.",
            });
            return false;
          }),
      );
    pendingUpdateRef.current = nextPromise;
    void nextPromise.finally(() => {
      if (pendingUpdateRef.current === nextPromise) pendingUpdateRef.current = null;
    });
  }

  function applyMode(next: PermissionMode) {
    if (reviewSettingsLocked || next === mode) return;
    const previous = mode;
    setMode(next);
    queueThreadUpdate({ mode: next }, () => setMode(previous), "Could not change mode");
  }

  function applyModel(nextProfileId: string, nextModel: ModelSelection) {
    const prevProfileId = profileId;
    const prevModel = model;
    setProfileId(nextProfileId);
    setModel(nextModel);
    queueThreadUpdate(
      { profileId: nextProfileId, model: nextModel },
      () => {
        setProfileId(prevProfileId);
        setModel(prevModel);
      },
      "Could not switch model",
    );
  }

  function toggleLight() {
    if (capabilities === undefined || lightMode === undefined) return;
    const when = whenLightCounts(capabilities);
    const next = !light;
    setLight(next);
    setNotice({
      text: next
        ? `Light ${when}. ${describeLightThread(lightMode)}`
        : `Back to your full setup ${when}.`,
      untilSent: true,
    });
    queueThreadUpdate(
      { light: next },
      () => {
        setLight(!next);
        setNotice(null);
      },
      "Could not change the light setting",
    );
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const items = event.clipboardData?.items;
    if (!items) return;
    const images: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) images.push(file);
      }
    }
    if (images.length > 0) {
      event.preventDefault();
      void draftFiles.addFiles(images);
    }
  }

  function insertText(replacement: string, start: number, end: number) {
    const next = text.slice(0, start) + replacement + text.slice(end);
    const nextCaret = start + replacement.length;
    setText(next);
    setCaret(nextCaret);
    setPopoverDismissed(true);
    requestAnimationFrame(() => {
      innerRef.current?.focus();
      innerRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function triggerInsert(prefix: "@" | "/") {
    setPopoverDismissed(false);
    if (prefix === "/") {
      const next = text.startsWith("/") ? text : "/" + text;
      setText(next);
      setCaret(1);
      requestAnimationFrame(() => {
        innerRef.current?.focus();
        innerRef.current?.setSelectionRange(1, 1);
      });
      return;
    }
    const position = innerRef.current?.selectionStart ?? text.length;
    const inserted = position > 0 && !/\s/.test(text[position - 1] ?? "") ? " @" : "@";
    const next = text.slice(0, position) + inserted + text.slice(position);
    const nextCaret = position + inserted.length;
    setText(next);
    setCaret(nextCaret);
    requestAnimationFrame(() => {
      innerRef.current?.focus();
      innerRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function runSlashCommand(command: SlashCommand) {
    setText("");
    setCaret(0);
    setPopoverDismissed(true);
    if (command.mode !== undefined) {
      const supported = capabilities?.permissionModes;
      if (supported && !supported.includes(command.mode)) {
        toast({
          kind: "warning",
          title: "Mode unavailable",
          message: `${providerEntry?.profile.label ?? "This provider"} does not support ${modeLabel(command.mode)} mode.`,
        });
        return;
      }
      applyMode(command.mode);
      return;
    }
    if (command.id === "clear") draftFiles.clearAll();
    else if (command.id === "diff") onOpenPanel?.("diff");
    else if (command.id === "terminal") onOpenPanel?.("terminal");
    else if (command.id === "usage-limits") setNotice({ text: usageLimitsSummary(providerEntry) });
    else if (command.id === "light") toggleLight();
    else if (command.id === "fork") {
      void client
        .call("threads.fork", { threadId: thread.id })
        .then((forked) => {
          toast({ kind: "success", title: "Thread forked" });
          navigate("/t/" + encodeURIComponent(forked.id));
        })
        .catch((error: unknown) =>
          toast({
            kind: "danger",
            title: "Could not fork thread",
            message: error instanceof Error ? error.message : "Try again.",
          }),
        );
    }
  }

  async function send() {
    if (empty || sending || draftFiles.uploading > 0) return;
    const { attachments } = draftFiles;
    const body = formatReferencesForMessage(references, text);
    const id = messageIdFor(thread.id, body, attachments);
    const message = { text, attachments, id, body };
    setSending(true);
    // The box is free for the next message at once and keeps the focus: anywhere else, its first
    // letters would answer an open approval.
    setText("");
    updateDraftFiles(thread.id, (draft) => ({ ...draft, attachments: [] }));
    innerRef.current?.focus();
    try {
      if (pendingUpdateRef.current !== null && !(await pendingUpdateRef.current)) {
        restoreDraft(thread.id, message);
        return;
      }
      await client.call("threads.send", {
        threadId: thread.id,
        text: body,
        attachments: attachments.map((item) => item.attachment),
        delivery: busy ? delivery : "queue",
        clientMessageId: id,
      });
      removeSentReferences(thread.id, references);
      releasePreviews(attachments);
      // One that came while this message was on its way is about the message after it.
      setNotice((shown) => (shown === notice && shown?.untilSent === true ? null : shown));
      onSent?.();
    } catch (error) {
      restoreDraft(thread.id, message);
      toast(describeFailure("Message not sent", error));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    try {
      await client.call("threads.interrupt", { threadId: thread.id, runId });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not stop",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  const popoverEntries: PopoverEntry[] = useMemo(() => {
    if (!trigger || popoverDismissed) return [];
    if (trigger.kind === "slash") {
      const q = trigger.query.toLowerCase();
      return SLASH_COMMANDS.filter(
        (cmd) =>
          (!reviewSettingsLocked || cmd.mode === undefined) &&
          (lightMode !== undefined || cmd.id !== "light") &&
          (cmd.id.includes(q) || cmd.description.toLowerCase().includes(q)),
      )
        .sort((left, right) => Number(right.id.startsWith(q)) - Number(left.id.startsWith(q)))
        .map((cmd) => ({
          id: "slash:" + cmd.id,
          label: cmd.name,
          detail: cmd.description,
          icon: cmd.icon,
          group: "Commands",
          onSelect: () => runSlashCommand(cmd),
        }));
    }
    const q = trigger.query.toLowerCase();
    const files: PopoverEntry[] = fileResults.map((entry) => ({
      id: "file:" + entry.path,
      label: entry.path,
      detail: entry.kind === "dir" ? "Directory" : "File",
      icon: entry.kind === "dir" ? "folder" : "file",
      group: "Files",
      onSelect: () => insertText(`@${entry.path} `, trigger.start, trigger.end),
    }));
    if (reviewSettingsLocked) return files;
    const models: PopoverEntry[] = modelOptions
      .filter(
        (option) =>
          q === "" ||
          option.label.toLowerCase().includes(q) ||
          option.detail.toLowerCase().includes(q),
      )
      .slice(0, 6)
      .map((option) => ({
        id: "mention-model:" + option.id,
        label: option.label,
        detail: option.detail,
        provider: option.provider,
        group: "Models",
        onSelect: () => {
          applyModel(option.profileId, option.model);
          insertText("", trigger.start, trigger.end);
        },
      }));
    return [...files, ...models];
  }, [
    fileResults,
    light,
    lightMode,
    modelOptions,
    popoverDismissed,
    reviewSettingsLocked,
    trigger,
  ]);

  const popoverOpen = trigger !== null && !popoverDismissed;
  const clampedActive =
    popoverEntries.length > 0 ? Math.min(activeOption, popoverEntries.length - 1) : 0;

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (popoverOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (popoverEntries.length > 0) {
          event.preventDefault();
          const delta = event.key === "ArrowDown" ? 1 : -1;
          setActiveOption((clampedActive + delta + popoverEntries.length) % popoverEntries.length);
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setPopoverDismissed(true);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        const chosen = popoverEntries[clampedActive];
        if (chosen) {
          event.preventDefault();
          chosen.onSelect();
          return;
        }
      }
    }

    if (isSendKey(event, sendKey)) {
      event.preventDefault();
      void send();
    } else if (event.key === "Escape" && stoppable) {
      event.preventDefault();
      void stop();
    } else if (event.key === "Tab" && event.shiftKey && cycleEnabled) {
      event.preventDefault();
      applyMode(nextMode(mode, capabilities?.permissionModes));
    }
  }

  const following = nextMode(mode, capabilities?.permissionModes);
  const modeTitle = reviewSettingsLocked
    ? "Reviewers and judges use Plan mode."
    : !cycleEnabled
      ? `${modeHint(mode)} Only one permission mode is supported by this provider.`
      : capabilities?.permissionModes.includes(mode)
        ? `${modeHint(mode)} Press Shift+Tab to change.`
        : `This provider does not support this mode. Press Shift+Tab to change to ${modeSentence(following)}.`;
  const canSwitchModel = !reviewSettingsLocked && modelOptions.length > 1;
  const stopLabel = busy
    ? "Stop the running turn"
    : stoppable
      ? "Stop the waiting agent"
      : "Stop the agents at work";
  const sendShortcut = sendKey === "mod-enter" ? "Mod+Enter" : "Enter";

  return (
    <div className="composer-wrap">
      {notice !== null && (
        <div className="notice composer__notice" role="status">
          <Icon name="info" />
          <p>{notice.text}</p>
          <IconButton icon="x" label="Dismiss notice" onClick={() => setNotice(null)} />
        </div>
      )}

      {thread.queuedCount > 0 && (
        <div className="composer__queued" role="status">
          <Icon name="clock" size="sm" />
          <span>
            {thread.queuedCount} {thread.queuedCount === 1 ? "message" : "messages"} queued
          </span>
        </div>
      )}

      <div className={"composer" + (busy ? " composer--busy" : "")}>
        {popoverOpen && (
          <ComposerPopover
            id={popoverId}
            label={trigger?.kind === "slash" ? "Slash commands" : "Mention files and models"}
            entries={popoverEntries}
            activeIndex={clampedActive}
            loading={trigger?.kind === "mention" && searchingFiles}
            emptyText={
              trigger?.kind === "slash" ? "No matching commands" : "No matching files or models"
            }
            onHover={setActiveOption}
          />
        )}
        <AttachmentChips attachments={draftFiles.attachments} onRemove={draftFiles.remove} />
        <ComposerReferences
          references={references}
          onRemove={(id) => removeComposerReference(thread.id, id)}
        />
        <textarea
          ref={(element) => {
            innerRef.current = element;
            if (typeof textareaRef === "function") textareaRef(element);
            else if (textareaRef !== null && "current" in textareaRef)
              textareaRef.current = element;
          }}
          className="composer__text"
          aria-label="Message"
          aria-controls={popoverOpen ? popoverId : undefined}
          aria-expanded={popoverOpen || undefined}
          aria-activedescendant={
            popoverOpen && popoverEntries[clampedActive]
              ? `${popoverId}-opt-${clampedActive}`
              : undefined
          }
          placeholder={
            busy
              ? "Queue a message for when this turn finishes"
              : `Message ${providerEntry?.profile.label ?? "the agent"}`
          }
          value={text}
          rows={1}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart ?? event.target.value.length);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? text.length)}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
        />

        <div className="composer__bar">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="composer__file-input"
            aria-label="Upload attachment"
            onChange={(event) => {
              const selected = event.target.files ? Array.from(event.target.files) : [];
              event.target.value = "";
              void draftFiles.addFiles(selected);
            }}
          />
          <Pill
            tone={modeTone(mode)}
            chevron={cycleEnabled}
            title={modeTitle}
            aria-label={"Permission mode: " + modeLabel(mode) + ". " + modeHint(mode)}
            aria-keyshortcuts={cycleEnabled ? "Shift+Tab" : undefined}
            disabled={!cycleEnabled}
            onClick={() => applyMode(following)}
          >
            {modeSentence(mode)}
          </Pill>

          <ModelPicker
            providers={shell?.providers}
            value={{ profileId, model }}
            placement="above"
            disabled={!canSwitchModel}
            returnFocus={() => innerRef.current?.focus()}
            onSelect={applyModel}
            trigger={(triggerProps) => (
              <Pill
                {...triggerProps}
                chevron={canSwitchModel}
                detail={model.effort}
                aria-label={`Model: ${model.model}${model.effort ? ` (${model.effort})` : ""}`}
                title={
                  canSwitchModel
                    ? "Switch model or reasoning effort"
                    : reviewSettingsLocked
                      ? "Model assigned for this review."
                      : "No alternate models available for enabled providers."
                }
              >
                {providerEntry && <Voice profile={providerEntry.profile} size={18} />}
                <span className="truncate">{modelDisplayName(providerEntry, model.model)}</span>
              </Pill>
            )}
          />

          <div className="composer__tools">
            {lightMode !== undefined && (
              <IconButton
                icon="feather"
                label="Light thread"
                aria-pressed={light}
                title={`Light thread. ${describeLightThread(lightMode)}`}
                onClick={toggleLight}
              />
            )}

            <IconButton
              icon="plus"
              label={draftFiles.uploading > 0 ? "Uploading attachment…" : "Attach file"}
              disabled={sending || draftFiles.uploading > 0}
              onClick={() => fileInputRef.current?.click()}
            />
            <IconButton
              icon="at-sign"
              label="Mention file or model"
              title="Mention a file or model (@)"
              disabled={sending}
              onClick={() => triggerInsert("@")}
            />
            <IconButton
              icon="slash"
              label="Slash commands"
              title="Slash commands (/)"
              disabled={sending}
              onClick={() => triggerInsert("/")}
            />
            <SendLaterButton
              threadId={thread.id}
              text={formatReferencesForMessage(references, text)}
              preview={text}
              remarks={sendLaterRemarks(references.length, draftFiles)}
              disabled={sending || (text.trim() === "" && references.length === 0)}
              returnFocus={() => innerRef.current?.focus()}
              // Both are of the render in which Schedule was pressed, so what was scheduled.
              onScheduled={() => {
                removeFromDraft(thread.id, text);
                removeSentReferences(thread.id, references);
              }}
            />
          </div>

          <div className="composer__end">
            {contextUsage && (
              <span
                className="composer__context num"
                data-tone={contextUsage.tone}
                title={contextUsage.title}
              >
                {contextUsage.text}
              </span>
            )}

            {busy && (
              <select
                className="composer__delivery"
                aria-label="Delivery mode"
                value={delivery}
                onChange={(event) => setDelivery(event.target.value as DeliveryMode)}
              >
                <option value="queue">Queue</option>
                {capabilities?.supportsSteer && <option value="steer">Steer</option>}
                <option value="interrupt">Interrupt</option>
              </select>
            )}
            {canStop(thread.status, agentsAtWork) && (
              <Button
                variant="danger"
                className="btn--mini"
                aria-label={stopLabel}
                aria-keyshortcuts={stoppable ? "Escape" : undefined}
                title={stoppable ? `${stopLabel} (Esc)` : stopLabel}
                onClick={() => void stop()}
              >
                Stop
              </Button>
            )}

            <Button
              variant="primary"
              className="btn--mini"
              aria-label={busy ? "Queue message" : "Send message"}
              aria-keyshortcuts={sendShortcut}
              title={`${busy ? "Queue" : "Send"} (${sendShortcut}), ${
                sendKey === "mod-enter" ? "Enter" : "Shift+Enter"
              } for a new line`}
              disabled={empty || sending || draftFiles.uploading > 0}
              onClick={() => void send()}
            >
              {busy ? "Queue" : "Send"}
              <Icon name="arrow-up" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
