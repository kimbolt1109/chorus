import type { PermissionMode, ProviderEntry, ProviderKind, ProviderProfile } from "@chorus/core";
import { useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Switch } from "@/ui/controls/Switch";
import { Badge } from "@/ui/display/Badge";
import { Meter } from "@/ui/display/Meter";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

import {
  formatReset,
  offeredModes,
  providerHealth,
  vendorSummary,
  withProfilePatch,
} from "./settingsModel";

const BUILTIN_PROFILE_IDS = new Set(["claude", "codex", "agy"]);
/** A long catalogue (OpenCode lists about 460 models) shows this many chips until asked for all. */
const MODEL_CHIP_LIMIT = 12;

const MODE_LABEL: Record<PermissionMode, string> = {
  plan: "Plan",
  ask: "Ask",
  edits: "Edits",
  auto: "Auto",
  full: "Full",
};

const LEAN_PROFILE = "Run with a Uriel-managed config: no user hooks, plugins or skills.";
/** What happens there to a hook that can stop a tool, for the CLIs whose allow rules it may limit. */
const LEAN_GUARD_HOOKS: Partial<Record<ProviderKind, string>> = {
  claude:
    " While a hook of yours can stop a tool, no saved allow rule counts, so an approval lasts one session.",
  codex: " If a hook can stop a tool, all hooks stay.",
};

/** Studio 2-column provider card: probe/quota, models, binary path, quota meters, lean & sessions. */
export function ProviderCard({ entry }: { entry: ProviderEntry }) {
  const { client } = useRpc();
  const toast = useToast();
  const [busy, setBusy] = useState<"probe" | "quota" | "save" | "remove" | "signin" | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  const profile = entry.profile;
  const [binaryDraft, setBinaryDraft] = useState(profile.binaryPath ?? "");
  const [launchArgsDraft, setLaunchArgsDraft] = useState((profile.launchArgs ?? []).join(" "));

  useEffect(() => {
    setBinaryDraft(profile.binaryPath ?? "");
  }, [profile.binaryPath]);

  useEffect(() => {
    setLaunchArgsDraft((profile.launchArgs ?? []).join(" "));
  }, [profile.launchArgs]);

  const health = providerHealth(entry.status);
  const vendors = vendorSummary(entry.status);
  const canConnectVendor = profile.flavor === "opencode" && entry.status?.installed === true;
  const isCustom = !BUILTIN_PROFILE_IDS.has(profile.id);
  const isGenericAcp = profile.kind === "acp" && profile.flavor === "generic";

  async function runAction(
    kind: "probe" | "quota" | "save" | "remove" | "signin",
    work: () => Promise<unknown>,
    failure: string,
    success?: string,
  ): Promise<boolean> {
    setBusy(kind);
    try {
      await work();
      if (success) toast({ kind: "success", title: success });
      return true;
    } catch (error) {
      toast({
        kind: "danger",
        title: failure,
        message: error instanceof Error ? error.message : "Try again.",
      });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function saveProfile(patch: Partial<ProviderProfile>) {
    await runAction(
      "save",
      () => client.call("providers.saveProfile", { profile: withProfilePatch(profile, patch) }),
      `Could not save ${profile.label}`,
    );
  }

  function commitBinaryPath() {
    const trimmed = binaryDraft.trim();
    const next = trimmed === "" ? null : trimmed;
    if (next === profile.binaryPath) return;
    void saveProfile({ binaryPath: next });
  }

  function commitLaunchArgs() {
    const tokens = launchArgsDraft
      .trim()
      .split(/\s+/)
      .filter((token) => token !== "");
    const next = tokens.length === 0 ? undefined : tokens;
    const current = (profile.launchArgs ?? []).join(" ");
    if ((next ?? []).join(" ") === current) return;
    void saveProfile({ launchArgs: next });
  }

  function connectVendor() {
    void runAction(
      "signin",
      async () => {
        const result = await client.call("backends.signIn", { cli: "opencode" });
        toast({ kind: result.launched ? "info" : "warning", title: result.message });
      },
      "Could not start sign-in",
    );
  }

  async function handleRemove() {
    const ok = await runAction(
      "remove",
      () => client.call("providers.removeProfile", { profileId: profile.id }),
      `Could not remove ${profile.label}`,
      `${profile.label} removed`,
    );
    if (ok) setConfirmRemove(false);
  }

  return (
    <article className="pcard" aria-label={profile.label}>
      <div className="pcard__head">
        <ProviderBadge {...badgeForProfile(profile)} large markOnly />
        <div className="pcard__title">
          <strong>{profile.label}</strong>
          <span className="pcard__ver mono">
            {entry.status?.version ? `${profile.id} ${entry.status.version}` : profile.id}
          </span>
        </div>
        <Badge variant={health.tone ?? undefined}>
          {health.tone === "success" && <Icon name="check" size="sm" />}
          {health.label}
        </Badge>
        <span className="spacer" />
        <Button
          variant="ghost"
          icon="refresh"
          loading={busy === "probe"}
          loadingLabel="Checking…"
          disabled={busy !== null}
          onClick={() =>
            void runAction(
              "probe",
              () => client.call("providers.probe", { profileId: profile.id }),
              `Could not check ${profile.label}`,
              `${profile.label} checked`,
            )
          }
        >
          Check
        </Button>
        <Button
          variant="ghost"
          icon="clock"
          loading={busy === "quota"}
          loadingLabel="Refreshing…"
          disabled={busy !== null || !entry.capabilities.reportsQuota}
          title={
            entry.capabilities.reportsQuota ? undefined : "This provider does not report quota."
          }
          onClick={() =>
            void runAction(
              "quota",
              () => client.call("providers.refreshQuota", { profileId: profile.id }),
              `Could not read ${profile.label} quota`,
              `${profile.label} quota refreshed`,
            )
          }
        >
          Quota
        </Button>
        <Switch
          checked={profile.enabled}
          disabled={busy !== null}
          label={<span className="sr-only">Enable {profile.label}</span>}
          onChange={(enabled) => void saveProfile({ enabled })}
        />
      </div>

      <div className="pcard__body">
        <div className="pcard__col">
          <div>
            <div className="pcard__label">Models</div>
            {vendors !== null && (
              <div className="pcard__vendors">
                <span className="faint">{vendors.label}</span>
                {canConnectVendor && (
                  <Button
                    variant="ghost"
                    icon="plus"
                    size="mini"
                    loading={busy === "signin"}
                    loadingLabel="Opening…"
                    disabled={busy !== null}
                    onClick={connectVendor}
                  >
                    Connect another
                  </Button>
                )}
              </div>
            )}
            {entry.status && entry.status.models.length > 0 ? (
              <>
                <div className="models">
                  {(showAllModels
                    ? entry.status.models
                    : entry.status.models.slice(0, MODEL_CHIP_LIMIT)
                  ).map((model) => {
                    const effortRange =
                      model.efforts.length >= 2
                        ? `${model.efforts[0]} to ${model.efforts.at(-1)}`
                        : (model.efforts[0] ?? model.quotaPool);
                    return (
                      <span className="mchip" key={model.id}>
                        <span>
                          {model.group === undefined ? model.label || model.id : model.id}
                        </span>
                        {effortRange && <small>{effortRange}</small>}
                      </span>
                    );
                  })}
                </div>
                {entry.status.models.length > MODEL_CHIP_LIMIT && (
                  <Button
                    variant="ghost"
                    size="mini"
                    onClick={() => setShowAllModels((open) => !open)}
                  >
                    {showAllModels
                      ? "Show fewer models"
                      : `Show all ${entry.status.models.length} models`}
                  </Button>
                )}
              </>
            ) : (
              <p className="faint">No models discovered yet. Run Check to inspect this CLI.</p>
            )}
          </div>

          <Input
            label="Executable"
            mono
            value={binaryDraft}
            placeholder={entry.status?.binaryPath ?? "Auto-detect on PATH"}
            help="Clear the field to auto-detect on PATH."
            disabled={busy === "save"}
            onChange={(event) => setBinaryDraft(event.target.value)}
            onBlur={commitBinaryPath}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
          />

          {isGenericAcp && (
            <Input
              label="Launch arguments"
              mono
              value={launchArgsDraft}
              placeholder="acp"
              help="Space-separated arguments passed after the executable. Empty defaults to acp."
              disabled={busy === "save"}
              onChange={(event) => setLaunchArgsDraft(event.target.value)}
              onBlur={commitLaunchArgs}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
          )}
        </div>

        <div className="pcard__col">
          <div>
            <div className="pcard__label">Quota windows</div>
            {entry.quota !== null && entry.quota.windows.length > 0 ? (
              <div className="windows">
                {entry.quota.windows.map((window) => {
                  const reset = formatReset(window.resetsAt);
                  return (
                    <Meter
                      key={window.id}
                      label={window.label}
                      value={window.usedPercent}
                      windowLabel="Used"
                      reset={reset ? `Resets ${reset}` : undefined}
                      thick
                    />
                  );
                })}
              </div>
            ) : (
              <p className="faint">No quota windows reported.</p>
            )}
          </div>

          <Switch
            label="Lean profile"
            description={LEAN_PROFILE + (LEAN_GUARD_HOOKS[profile.kind] ?? "")}
            checked={profile.lean}
            disabled={busy !== null}
            onChange={(lean) => void saveProfile({ lean })}
          />

          <div className="setting">
            <div className="setting__text">
              <div className="setting__label" id={`max-sessions-${profile.id}`}>
                Max sessions
              </div>
              <div className="setting__help">Open at the same time on this account.</div>
            </div>
            <div
              className="stepper-input"
              role="group"
              aria-labelledby={`max-sessions-${profile.id}`}
            >
              <button
                type="button"
                aria-label={`Fewer concurrent sessions for ${profile.label}`}
                disabled={busy !== null || profile.maxConcurrentSessions <= 1}
                onClick={() =>
                  void saveProfile({
                    maxConcurrentSessions: Math.max(1, profile.maxConcurrentSessions - 1),
                  })
                }
              >
                <MinusGlyph />
              </button>
              <output className="num">{profile.maxConcurrentSessions}</output>
              <button
                type="button"
                aria-label={`More concurrent sessions for ${profile.label}`}
                disabled={busy !== null || profile.maxConcurrentSessions >= 8}
                onClick={() =>
                  void saveProfile({
                    maxConcurrentSessions: Math.min(8, profile.maxConcurrentSessions + 1),
                  })
                }
              >
                <Icon name="plus" size="sm" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {entry.status !== null && entry.status.warnings.length > 0 && (
        <div className="pcard__warnings">
          <div className="notice notice--warning" role="status">
            <Icon name="alert-triangle" />
            <div>
              {entry.status.warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="pcard__foot">
        <span className="faint">
          Modes:{" "}
          {offeredModes(entry)
            .map((mode) => MODE_LABEL[mode])
            .join(", ")}
        </span>
        <span className="spacer" />
        {isCustom && (
          <Button
            variant="ghost"
            icon="x"
            disabled={busy !== null}
            onClick={() => setConfirmRemove(true)}
          >
            Remove
          </Button>
        )}
      </div>

      {confirmRemove && (
        <Dialog
          title={`Remove ${profile.label}?`}
          description="Uriel will stop tracking this provider profile. Existing threads stay in your history."
          onDismiss={() => {
            if (busy !== "remove") setConfirmRemove(false);
          }}
          footer={
            <>
              <Button
                variant="ghost"
                disabled={busy === "remove"}
                onClick={() => setConfirmRemove(false)}
              >
                Cancel
              </Button>
              <Button
                variant="danger-solid"
                loading={busy === "remove"}
                loadingLabel="Removing…"
                onClick={() => void handleRemove()}
              >
                Remove provider
              </Button>
            </>
          }
        />
      )}
    </article>
  );
}

function MinusGlyph() {
  return (
    <svg
      className="icon icon--sm"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M5 12h14" />
    </svg>
  );
}
