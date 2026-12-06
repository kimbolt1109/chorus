import type {
  Device,
  PermissionMode,
  Preferences,
  ProviderEntry,
  ProviderProfile,
  TeamOptions,
} from "@chorus/core";
import { useEffect, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useShell } from "@/features/sync/useShell";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Badge } from "@/ui/display/Badge";
import { Card } from "@/ui/display/Card";
import { Meter } from "@/ui/display/Meter";
import { badgeForProfile, ProviderBadge } from "@/ui/display/ProviderBadge";
import { useToast } from "@/ui/overlays/useToast";
import { Icon } from "@/ui/icons/Icon";

import {
  formatReset,
  offeredModes,
  preferencesPatch,
  providerHealth,
  withProfilePatch,
} from "./settingsModel";
import "./Settings.css";

const MODE_LABEL: Record<PermissionMode, string> = {
  plan: "Plan",
  ask: "Ask",
  edits: "Edits",
  auto: "Auto",
  full: "Full",
};

export function SettingsView({ section }: { section?: string }) {
  const { client } = useRpc();
  const { data: shell } = useShell();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [preferences, setPreferences] = useState<Preferences | null>(null);

  useEffect(() => {
    client
      .call("preferences.get", {})
      .then(setPreferences)
      .catch((error: unknown) =>
        toast({
          kind: "danger",
          title: "Could not read preferences",
          message: error instanceof Error ? error.message : undefined,
        }),
      );
  }, [client, toast]);

  async function save(changes: Partial<Preferences>, failure: string) {
    if (preferences === null) return;
    const patch = preferencesPatch(preferences, changes);
    setBusy("preferences");
    try {
      const next = await client.call("preferences.update", { patch });
      setPreferences(next);
    } catch (error) {
      toast({
        kind: "danger",
        title: failure,
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(null);
    }
  }

  const providers = shell?.providers ?? [];

  return (
    <div className="settings">
      <nav className="settings__nav" aria-label="Settings sections">
        <a href="#providers" aria-current={when(section, "providers")}>
          Providers
        </a>
        <a href="#team" aria-current={when(section, "team")}>
          Team defaults
        </a>
        <a href="#preferences" aria-current={when(section, "preferences")}>
          Preferences
        </a>
        <a href="#remote" aria-current={when(section, "remote")}>
          Remote access
        </a>
      </nav>

      <div className="settings__scroll">
        <section className="set-section" id="providers">
          <header className="section-head">
            <h2>Providers</h2>
            <span className="muted">
              Sign-in, models and quota windows as each CLI reports them.
            </span>
          </header>
          <div className="set-stack">
            {providers.map((entry) => (
              <ProviderCard key={entry.profile.id} entry={entry} />
            ))}
          </div>
        </section>

        <section className="set-section" id="team">
          <header className="section-head">
            <h2>Team defaults</h2>
            <span className="muted">Used for every new team run; a run can override them.</span>
          </header>
          <TeamDefaults
            defaults={preferences?.teamDefaults ?? null}
            providers={providers}
            busy={busy === "preferences"}
            save={(teamDefaults) => void save({ teamDefaults }, "Could not save team defaults")}
          />
        </section>

        <section className="set-section" id="preferences">
          <header className="section-head">
            <h2>Preferences</h2>
            <span className="muted">How the app behaves for you.</span>
          </header>
          {preferences === null ? (
            <p className="faint">Loading…</p>
          ) : (
            <div className="set-stack">
              <Card title="Appearance">
                <div className="form-grid">
                  <Select
                    label="Theme"
                    value={preferences.theme}
                    onChange={(event) =>
                      void save(
                        { theme: event.target.value as Preferences["theme"] },
                        "Could not save the theme",
                      )
                    }
                  >
                    <option value="system">Match the system</option>
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                  </Select>
                  <Select
                    label="Assistant text"
                    value={preferences.streaming}
                    onChange={(event) =>
                      void save(
                        { streaming: event.target.value as Preferences["streaming"] },
                        "Could not save how text streams",
                      )
                    }
                  >
                    <option value="paragraph">Appear as it is written</option>
                    <option value="turn">Appear when the turn ends</option>
                  </Select>
                  <Select
                    label="Send with"
                    value={preferences.sendKey}
                    onChange={(event) =>
                      void save(
                        { sendKey: event.target.value as Preferences["sendKey"] },
                        "Could not save the send key",
                      )
                    }
                  >
                    <option value="enter">Enter</option>
                    <option value="mod-enter">Ctrl+Enter</option>
                  </Select>
                  <Select
                    label="Default permission mode"
                    value={preferences.defaultMode}
                    onChange={(event) =>
                      void save(
                        { defaultMode: event.target.value as PermissionMode },
                        "Could not save the default mode",
                      )
                    }
                  >
                    {(["plan", "ask", "edits", "auto", "full"] as const).map((mode) => (
                      <option key={mode} value={mode}>
                        {MODE_LABEL[mode]}
                      </option>
                    ))}
                  </Select>
                </div>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={preferences.notifications}
                    onChange={(event) =>
                      void save(
                        { notifications: event.target.checked },
                        "Could not save notifications",
                      )
                    }
                  />
                  <span>Notify me when a turn needs an approval or a team run reaches a gate.</span>
                </label>
              </Card>
            </div>
          )}
        </section>

        <section className="set-section" id="remote">
          <header className="section-head">
            <h2>Remote access</h2>
            <span className="muted">
              Off by default. Turning it on lets a phone or another computer reach this server.
            </span>
          </header>
          {preferences === null ? (
            <p className="faint">Loading…</p>
          ) : (
            <div className="set-stack">
              <Card title="Server">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={preferences.remote.enabled}
                    onChange={(event) =>
                      void save(
                        { remote: { ...preferences.remote, enabled: event.target.checked } },
                        "Could not change remote access",
                      )
                    }
                  />
                  <span>Listen beyond this computer</span>
                </label>
                <div className="form-grid">
                  <Input
                    label="Host"
                    mono
                    value={preferences.remote.host}
                    onChange={(event) =>
                      void save(
                        { remote: { ...preferences.remote, host: event.target.value } },
                        "Could not save the host",
                      )
                    }
                  />
                  <Input
                    label="Port"
                    mono
                    value={String(preferences.remote.port)}
                    onChange={(event) =>
                      void save(
                        {
                          remote: {
                            ...preferences.remote,
                            port: Number(event.target.value) || 4317,
                          },
                        },
                        "Could not save the port",
                      )
                    }
                  />
                </div>
              </Card>
              <Pairing busy={busy === "pair"} />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function when(section: string | undefined, name: string): "page" | undefined {
  return section === name ? "page" : undefined;
}

function ProviderCard({ entry }: { entry: ProviderEntry }) {
  const { client } = useRpc();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const health = providerHealth(entry.status);
  const profile = entry.profile;

  async function run(work: () => Promise<unknown>, failure: string) {
    setBusy(failure);
    try {
      await work();
    } catch (error) {
      toast({
        kind: "danger",
        title: failure,
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(null);
    }
  }

  async function saveProfile(patch: Partial<ProviderProfile>) {
    await run(
      () => client.call("providers.saveProfile", { profile: withProfilePatch(profile, patch) }),
      "Could not save the provider",
    );
  }

  return (
    <Card
      title={profile.label}
      actions={
        <>
          <Badge variant={health.tone ?? undefined}>{health.label}</Badge>
          <ProviderBadge provider={badgeForProfile(profile).provider} markOnly />
        </>
      }
    >
      <div className="pcard">
        <div className="pcard__head">
          <ProviderBadge {...badgeForProfile(profile)} model={entry.status?.models[0]?.id} />
          <span className="spacer" />
          <Button
            variant="ghost"
            icon="refresh"
            loading={busy === "Probe"}
            onClick={() =>
              void run(
                () => client.call("providers.probe", { profileId: profile.id }),
                "Probe failed",
              )
            }
          >
            Check
          </Button>
          <Button
            variant="ghost"
            icon="clock"
            loading={busy === "Quota"}
            onClick={() =>
              void run(
                () => client.call("providers.refreshQuota", { profileId: profile.id }),
                "Could not read quota",
              )
            }
          >
            Quota
          </Button>
        </div>

        <dl className="kv">
          <dt>Version</dt>
          <dd className="mono">{entry.status?.version ?? "unknown"}</dd>
          <dt>Binary</dt>
          <dd className="mono truncate">
            {entry.status?.binaryPath ?? profile.binaryPath ?? "auto"}
          </dd>
          <dt>Models</dt>
          <dd>
            {entry.status?.models.map((model) => model.label || model.id).join(", ") || "none"}
          </dd>
        </dl>

        {entry.quota !== null && entry.quota.windows.length > 0 && (
          <div className="quota">
            {entry.quota.windows.map((window) => (
              <Meter
                key={window.id}
                label={window.label}
                value={window.usedPercent}
                reset={formatReset(window.resetsAt) ?? undefined}
              />
            ))}
          </div>
        )}

        {entry.status !== null && entry.status.warnings.length > 0 && (
          <div className="notice" data-level="warning">
            <Icon name="alert-triangle" />
            <div>
              {entry.status.warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </div>
          </div>
        )}

        <div className="pcard__foot">
          <label className="check-row">
            <input
              type="checkbox"
              checked={profile.enabled}
              onChange={(event) => void saveProfile({ enabled: event.target.checked })}
            />
            <span>Use this provider</span>
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={profile.lean}
              onChange={(event) => void saveProfile({ lean: event.target.checked })}
            />
            <span>Lean profile (no personal hooks or skills)</span>
          </label>
          <Select
            label="Concurrent sessions"
            value={String(profile.maxConcurrentSessions)}
            onChange={(event) =>
              void saveProfile({ maxConcurrentSessions: Number(event.target.value) })
            }
          >
            {[1, 2, 3, 4].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </Select>
          <span className="faint">
            Modes:{" "}
            {offeredModes(entry)
              .map((mode) => MODE_LABEL[mode])
              .join(", ")}
          </span>
        </div>
      </div>
    </Card>
  );
}

function TeamDefaults({
  defaults,
  providers,
  busy,
  save,
}: {
  defaults: TeamOptions | null;
  providers: readonly ProviderEntry[];
  busy: boolean;
  save(defaults: TeamOptions | null): void;
}) {
  const options = providers.filter((entry) => entry.profile.enabled);
  const models = options.flatMap((entry) =>
    (entry.status?.models ?? []).map((model) => ({
      profileId: entry.profile.id,
      model: model.id,
      label: `${entry.profile.label} · ${model.label || model.id}`,
    })),
  );
  const first = models[0];

  if (defaults === null) {
    return (
      <Card title="No defaults yet">
        <p className="muted">
          Pick a conductor and one model for each difficulty. New team runs start from these.
        </p>
        <Button
          variant="primary"
          disabled={first === undefined || busy}
          onClick={() => {
            if (first === undefined) return;
            const ref = { profileId: first.profileId, model: first.model };
            save({
              conductor: ref,
              routing: {
                easy: [ref],
                medium: [ref],
                hard: [ref],
                hardest: [ref],
                reviewers: [ref],
                judges: [ref],
              },
              maxParallel: 3,
              reviewersPerTask: 1,
              maxReviewRounds: 3,
              passScore: 80,
              requirePlanApproval: true,
              requireFinalApproval: true,
              checkCommand: null,
              usageCutoffPercent: 90,
            });
          }}
        >
          Use {first?.label ?? "the first model"}
        </Button>
      </Card>
    );
  }

  const conductor = defaults.conductor;

  return (
    <Card title="Plan and review">
      <div className="form-grid">
        <Select
          label="Conductor"
          value={conductor.profileId + "|" + conductor.model}
          onChange={(event) => {
            const [profileId, model] = event.target.value.split("|");
            if (profileId === undefined || model === undefined) return;
            save({ ...defaults, conductor: { profileId, model } });
          }}
        >
          {models.map((model) => (
            <option key={model.profileId + model.model} value={model.profileId + "|" + model.model}>
              {model.label}
            </option>
          ))}
        </Select>
        <Select
          label="Parallel tasks"
          value={String(defaults.maxParallel)}
          onChange={(event) => save({ ...defaults, maxParallel: Number(event.target.value) })}
        >
          {[1, 2, 3, 4, 5, 6, 7, 8].map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </Select>
        <Select
          label="Reviewers per task"
          value={String(defaults.reviewersPerTask)}
          onChange={(event) => save({ ...defaults, reviewersPerTask: Number(event.target.value) })}
        >
          {[0, 1, 2, 3].map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </Select>
        <Input
          label="Pass score"
          mono
          value={String(defaults.passScore)}
          onChange={(event) => save({ ...defaults, passScore: Number(event.target.value) || 80 })}
        />
      </div>
      <label className="check-row">
        <input
          type="checkbox"
          checked={defaults.requirePlanApproval}
          onChange={(event) => save({ ...defaults, requirePlanApproval: event.target.checked })}
        />
        <span>Wait for me to approve the plan before any work starts</span>
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          checked={defaults.requireFinalApproval}
          onChange={(event) => save({ ...defaults, requireFinalApproval: event.target.checked })}
        />
        <span>Wait for me to merge or open a pull request at the end</span>
      </label>
      <Input
        label="Integration check command"
        help="Run after the tasks are merged. Empty means the project's own command."
        mono
        value={defaults.checkCommand ?? ""}
        onChange={(event) =>
          save({
            ...defaults,
            checkCommand: event.target.value.trim() === "" ? null : event.target.value,
          })
        }
      />
    </Card>
  );
}

function Pairing({ busy }: { busy: boolean }) {
  const { client } = useRpc();
  const toast = useToast();
  const [devices, setDevices] = useState<Device[]>([]);
  const [code, setCode] = useState<{ code: string; expiresAt: string; urls: string[] } | null>(
    null,
  );

  useEffect(() => {
    client
      .call("devices.list", {})
      .then(setDevices)
      .catch(() => setDevices([]));
  }, [client]);

  async function pair() {
    try {
      const result = await client.call("devices.createPairingCode", {});
      setCode(result);
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not create a pairing code",
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }

  async function revoke(deviceId: string) {
    try {
      await client.call("devices.revoke", { deviceId });
      setDevices((current) => current.filter((device) => device.id !== deviceId));
    } catch (error) {
      toast({
        kind: "danger",
        title: "Could not revoke the device",
        message: error instanceof Error ? error.message : undefined,
      });
    }
  }

  return (
    <Card title="Paired devices">
      <p className="muted">
        Enter a one-time code on the phone, or open the link here, to pair it with this computer.
      </p>
      <div className="pair">
        <span className="pair__code mono">{code?.code ?? "———"}</span>
        <Button variant="primary" icon="plus" loading={busy} onClick={() => void pair()}>
          New pairing code
        </Button>
      </div>
      {code !== null && (
        <ul className="pair__urls">
          {code.urls.map((url) => (
            <li key={url}>
              <a className="mono" href={url}>
                {url}
              </a>
            </li>
          ))}
        </ul>
      )}
      {devices.length === 0 ? (
        <p className="faint">No devices paired yet.</p>
      ) : (
        <div className="devices">
          {devices.map((device) => (
            <div className="device" key={device.id}>
              <Icon name="terminal" />
              <span>{device.name}</span>
              <span className="faint num">
                {device.lastSeenAt === null
                  ? "never used"
                  : new Date(device.lastSeenAt).toLocaleDateString()}
              </span>
              <span className="spacer" />
              <Button variant="ghost" icon="x" onClick={() => void revoke(device.id)}>
                Revoke
              </Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
