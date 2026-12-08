import {
  isReadOnlyTeamRole,
  type ModelSelection,
  type PermissionMode,
  type RpcResult,
  type Thread,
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

import type { PanelTab } from "@/features/panel/Panel";
import { navigate } from "@/features/routing/routes";
import { useCompactLayout } from "@/features/shell/useCompactLayout";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { platformModifier } from "@/lib/keyboard";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Kbd } from "@/ui/controls/Kbd";
import { Pill } from "@/ui/controls/Pill";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { AttachmentChips, useComposerAttachments } from "./ComposerAttachments";
import {
  clearComposerReferences,
  formatReferencesForMessage,
  removeComposerReference,
  useComposerReferences,
} from "./composerDraftBus";
import { ComposerReferences } from "./ComposerReferences";
import {
  buildModelOptions,
  detectComposerTrigger,
  formatContextUsage,
  SLASH_COMMANDS,
  usageLimitsSummary,
  type SlashCommand,
} from "./composerMenus";
import { ComposerPopover, type PopoverEntry } from "./ComposerPopover";
import { canCycleModes, modeHint, modeLabel, modeTone, nextMode } from "./permissionModes";
import "./Composer.css";

const MIN_HEIGHT = 52;
const MAX_HEIGHT = 240;

type DeliveryMode = "queue" | "steer" | "interrupt";
type FileSearchEntry = RpcResult<"files.search">[number];

export function Composer({
  thread,
  textareaRef,
  seed,
  onSent,
  onOpenPanel,
}: {
  thread: Thread;
  /** Focused when the thread opens and when a dialog closes. */
  textareaRef: Ref<HTMLTextAreaElement>;
  /** Replaces the draft whenever a new object arrives (an example prompt was picked). */
  seed?: { text: string } | null;
  onSent?(): void;
  onOpenPanel?(tab?: PanelTab): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const { data: shell } = useShell();
  const { preferences } = usePreferences();
  const compact = useCompactLayout();
  const popoverId = useId();
  const draftFiles = useComposerAttachments();
  const references = useComposerReferences(thread.id);

  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [sending, setSending] = useState(false);
  const [mode, setMode] = useState<PermissionMode>(thread.mode);
  const [profileId, setProfileId] = useState(thread.profileId);
  const [model, setModel] = useState<ModelSelection>(thread.model);
  const [delivery, setDelivery] = useState<DeliveryMode>("queue");
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [popoverDismissed, setPopoverDismissed] = useState(false);
  const [activeOption, setActiveOption] = useState(0);
  const [fileResults, setFileResults] = useState<FileSearchEntry[]>([]);
  const [searchingFiles, setSearchingFiles] = useState(false);
  const [limitsNotice, setLimitsNotice] = useState<string | null>(null);

  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingUpdateRef = useRef<Promise<boolean> | null>(null);

  const providerEntry = shell?.providers.find((entry) => entry.profile.id === profileId);
  const capabilities = providerEntry?.capabilities;
  const reviewSettingsLocked = isReadOnlyTeamRole(thread.team?.role);
  const cycleEnabled = !reviewSettingsLocked && canCycleModes(capabilities);
  const busy = thread.status === "running" || thread.status === "starting";
  const empty =
    text.trim() === "" && draftFiles.attachments.length === 0 && references.length === 0;
  const modelOptions = useMemo(() => buildModelOptions(shell?.providers), [shell?.providers]);
  const trigger = useMemo(() => detectComposerTrigger(text, caret), [text, caret]);
  const contextUsage = formatContextUsage(thread.tokens);
  const sendKey = preferences.sendKey;

  useEffect(() => setMode(thread.mode), [thread.mode]);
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
    if (!compact) innerRef.current?.focus();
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
    patch: { mode?: PermissionMode; profileId?: string; model?: ModelSelection },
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
    setModelMenuOpen(false);
    queueThreadUpdate(
      { profileId: nextProfileId, model: nextModel },
      () => {
        setProfileId(prevProfileId);
        setModel(prevModel);
      },
      "Could not switch model",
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
    setModelMenuOpen(false);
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
    else if (command.id === "usage-limits") setLimitsNotice(usageLimitsSummary(providerEntry));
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
    const draftText = text;
    const body = formatReferencesForMessage(references, draftText);
    const snapshot = draftFiles.attachments;
    setSending(true);
    try {
      if (pendingUpdateRef.current !== null) {
        const synced = await pendingUpdateRef.current;
        if (!synced) return;
      }
      setText("");
      draftFiles.setAttachments([]);
      await client.call("threads.send", {
        threadId: thread.id,
        text: body,
        attachments: snapshot.map((item) => item.attachment),
        delivery: busy ? delivery : "queue",
      });
      clearComposerReferences(thread.id);
      for (const item of snapshot) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      onSent?.();
    } catch (error) {
      setText(draftText);
      draftFiles.setAttachments(snapshot);
      toast({
        kind: "danger",
        title: "Message not sent",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setSending(false);
      innerRef.current?.focus();
    }
  }

  async function stop() {
    try {
      await client.call("threads.interrupt", { threadId: thread.id });
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not stop",
        message: error instanceof Error ? error.message : "Try again.",
      });
    }
  }

  const popoverEntries: PopoverEntry[] = useMemo(() => {
    if (modelMenuOpen) {
      return modelOptions.map((option) => ({
        id: option.id,
        label: option.label,
        detail: option.detail,
        provider: option.provider,
        group: "Models",
        onSelect: () => applyModel(option.profileId, option.model),
      }));
    }
    if (!trigger || popoverDismissed) return [];
    if (trigger.kind === "slash") {
      const q = trigger.query.toLowerCase();
      return SLASH_COMMANDS.filter(
        (cmd) =>
          (!reviewSettingsLocked || cmd.mode === undefined) &&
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
  }, [fileResults, modelMenuOpen, modelOptions, popoverDismissed, reviewSettingsLocked, trigger]);

  const popoverOpen = modelMenuOpen || (trigger !== null && !popoverDismissed);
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
        setModelMenuOpen(false);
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

    const modPressed = platformModifier() === "Meta" ? event.metaKey : event.ctrlKey;
    const isSendTrigger =
      sendKey === "mod-enter"
        ? event.key === "Enter" && modPressed
        : event.key === "Enter" &&
          !event.shiftKey &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey;

    if (isSendTrigger) {
      event.preventDefault();
      void send();
    } else if (event.key === "Escape" && busy) {
      event.preventDefault();
      void stop();
    } else if (event.key === "Tab" && event.shiftKey && cycleEnabled) {
      event.preventDefault();
      applyMode(nextMode(mode, capabilities?.permissionModes));
    }
  }

  const modeDisabledReason = reviewSettingsLocked
    ? "Reviewers and judges use Plan mode."
    : cycleEnabled
      ? `${modeHint(mode)} Press Shift+Tab to change.`
      : `${modeHint(mode)} Only one permission mode is supported by this provider.`;
  const canSwitchModel = !reviewSettingsLocked && modelOptions.length > 1;
  const sendShortcut = sendKey === "mod-enter" ? "Mod+Enter" : "Enter";

  return (
    <div className="composer-wrap">
      {popoverOpen && (
        <ComposerPopover
          id={popoverId}
          label={
            modelMenuOpen
              ? "Choose model"
              : trigger?.kind === "slash"
                ? "Slash commands"
                : "Mention files and models"
          }
          entries={popoverEntries}
          activeIndex={clampedActive}
          loading={trigger?.kind === "mention" && searchingFiles}
          emptyText={
            trigger?.kind === "slash"
              ? "No matching commands"
              : trigger?.kind === "mention"
                ? "No matching files or models"
                : "No models available"
          }
          onHover={setActiveOption}
        />
      )}

      {limitsNotice !== null && (
        <div className="notice composer__notice" role="status">
          <Icon name="info" />
          <p>{limitsNotice}</p>
          <IconButton icon="x" label="Dismiss usage limits" onClick={() => setLimitsNotice(null)} />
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
          placeholder={busy ? "Queue a message for when this turn finishes" : "Describe a task"}
          value={text}
          rows={1}
          disabled={sending}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart ?? event.target.value.length);
            if (modelMenuOpen) setModelMenuOpen(false);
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
          <IconButton
            icon="paperclip"
            label={draftFiles.uploading > 0 ? "Uploading attachment…" : "Attach file"}
            disabled={sending || draftFiles.uploading > 0}
            onClick={() => fileInputRef.current?.click()}
          />
          <IconButton
            icon="at-sign"
            label="Mention file or model"
            disabled={sending}
            onClick={() => triggerInsert("@")}
          />
          <IconButton
            icon="slash"
            label="Slash commands"
            disabled={sending}
            onClick={() => triggerInsert("/")}
          />

          <Pill
            chevron={canSwitchModel}
            detail={model.effort}
            aria-label={`Model: ${model.model}${model.effort ? ` (${model.effort})` : ""}`}
            aria-expanded={modelMenuOpen}
            disabled={!canSwitchModel}
            title={
              canSwitchModel
                ? "Switch model or reasoning effort"
                : reviewSettingsLocked
                  ? "Model assigned for this review."
                  : "No alternate models available for enabled providers."
            }
            onClick={() => {
              setModelMenuOpen((open) => !open);
              setActiveOption(0);
            }}
          >
            {providerEntry && (
              <ProviderBadge {...badgeForProfile(providerEntry.profile)} markOnly />
            )}
            <span className="truncate">{model.model}</span>
          </Pill>

          <Pill
            tone={modeTone(mode)}
            title={modeDisabledReason}
            aria-label={"Permission mode: " + modeLabel(mode) + ". " + modeHint(mode)}
            aria-keyshortcuts={cycleEnabled ? "Shift+Tab" : undefined}
            disabled={!cycleEnabled}
            onClick={() => applyMode(nextMode(mode, capabilities?.permissionModes))}
          >
            <Icon name="shield" size="sm" />
            <span>{modeLabel(mode)}</span>
            {cycleEnabled && <Kbd keys="Shift+Tab" />}
          </Pill>

          <span className="spacer" />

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
            <>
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
              <Button
                variant="danger"
                className="composer__stop"
                aria-label="Stop the running turn"
                aria-keyshortcuts="Escape"
                onClick={() => void stop()}
              >
                Stop
                <Kbd keys="Esc" />
              </Button>
            </>
          )}

          <button
            type="button"
            className="icon-btn icon-btn--send"
            aria-label={busy ? "Queue message" : "Send message"}
            aria-keyshortcuts={sendShortcut}
            disabled={empty || sending || draftFiles.uploading > 0}
            onClick={() => void send()}
          >
            <Icon name="arrow-up" />
          </button>
        </div>
      </div>

      <div className="composer__hint" aria-hidden="true">
        <span className="composer__hint-item">
          <Kbd keys="@" /> files and models
        </span>
        <span className="composer__hint-item">
          <Kbd keys="/" /> commands
        </span>
        <span className="composer__hint-item">
          <Kbd keys="Mod+V" /> paste image
        </span>
        <span className="composer__hint-right">
          <span className="composer__hint-item">
            <Kbd keys={sendShortcut} /> {busy ? delivery : "send"}
          </span>
          <span className="composer__hint-item">
            <Kbd keys={sendKey === "mod-enter" ? "Enter" : "Shift+Enter"} /> new line
          </span>
        </span>
      </div>
    </div>
  );
}
