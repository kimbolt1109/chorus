import type { Preferences } from "@chorus/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { navigate } from "@/features/routing/routes";
import { usePreferences } from "@/features/sync/usePreferences";
import { useShell } from "@/features/sync/useShell";
import { Button } from "@/ui/controls/Button";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { AboutSection } from "./AboutSection";
import { AddProviderDialog } from "./AddProviderDialog";
import { KeybindingsSection } from "./KeybindingsSection";
import { MaintenanceSection } from "./MaintenanceSection";
import { PairingSection } from "./PairingSection";
import { PreferencesSection } from "./PreferencesSection";
import { ProviderCard } from "./ProviderCard";
import { RoutingTableEditor } from "./RoutingTableEditor";
import { preferencesPatch } from "./settingsModel";
import { SettingsSection } from "./SettingsSection";
import { TeamDefaults } from "./TeamDefaults";
import "./Settings.css";

type SectionId =
  | "providers"
  | "routing"
  | "team"
  | "preferences"
  | "keybindings"
  | "maintenance"
  | "about"
  | "remote";

const SECTIONS: readonly { id: SectionId; label: string }[] = [
  { id: "providers", label: "Providers" },
  { id: "routing", label: "Routing" },
  { id: "team", label: "Team defaults" },
  { id: "preferences", label: "Preferences" },
  { id: "keybindings", label: "Keybindings" },
  { id: "maintenance", label: "Maintenance" },
  { id: "about", label: "About" },
  { id: "remote", label: "Remote access" },
];

function isSectionId(value: string | undefined): value is SectionId {
  return SECTIONS.some((item) => item.id === value);
}

export function SettingsView({ section }: { section?: string }) {
  const {
    preferences,
    ready,
    error: prefsError,
    reload: loadPreferences,
    updatePreferences,
  } = usePreferences();
  const { data: shell } = useShell();
  const toast = useToast();

  const [busyCount, setBusyCount] = useState(0);
  const busy = busyCount > 0;
  const [addingProvider, setAddingProvider] = useState(false);
  const [activeSection, setActiveSection] = useState<SectionId>(
    isSectionId(section) ? section : "providers",
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Partial<Record<SectionId, HTMLElement | null>>>({});

  useEffect(() => {
    if (!isSectionId(section)) return;
    setActiveSection(section);
    const target = sectionRefs.current[section];
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [section, ready]);

  useEffect(() => {
    const root = scrollRef.current;
    if (root === null || typeof IntersectionObserver === "undefined") return;

    const visible = new Set<SectionId>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.id as SectionId;
          if (entry.isIntersecting) visible.add(id);
          else visible.delete(id);
        }
        const topmost = SECTIONS.find((item) => visible.has(item.id));
        if (topmost !== undefined) setActiveSection(topmost.id);
      },
      { root, rootMargin: "-10% 0px -65% 0px", threshold: 0 },
    );

    for (const item of SECTIONS) {
      const node = sectionRefs.current[item.id];
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, []);

  async function save(
    changes: Partial<Preferences>,
    failure: string,
    success?: string,
  ): Promise<boolean> {
    if (!ready) return false;
    const patch = preferencesPatch(preferences, changes);

    setBusyCount((count) => count + 1);
    try {
      await updatePreferences(patch);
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
      setBusyCount((count) => Math.max(0, count - 1));
    }
  }

  async function saveRemote(nextRemote: Preferences["remote"]): Promise<string | null> {
    if (!ready) return "Preferences are still loading.";
    const patch = preferencesPatch(preferences, { remote: nextRemote });
    setBusyCount((count) => count + 1);
    try {
      await updatePreferences(patch);
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not update remote access.";
      toast({ kind: "danger", title: "Could not save remote access", message });
      return message;
    } finally {
      setBusyCount((count) => Math.max(0, count - 1));
    }
  }

  function jumpToSection(id: SectionId) {
    setActiveSection(id);
    navigate(`/settings/${id}`);
    const target = sectionRefs.current[id];
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  const providers = shell?.providers ?? [];
  const existingIds = useMemo(
    () => new Set(providers.map((entry) => entry.profile.id)),
    [providers],
  );

  function setSectionRef(id: SectionId) {
    return (el: HTMLElement | null) => {
      sectionRefs.current[id] = el;
    };
  }

  return (
    <div className="settings">
      <nav className="settings__nav" aria-label="Settings sections">
        <h2 className="settings__nav-title">Settings</h2>
        {SECTIONS.map((item) => (
          <a
            key={item.id}
            className="nav-item"
            href={`/settings/${item.id}`}
            aria-current={activeSection === item.id ? "location" : undefined}
            onClick={(event) => {
              event.preventDefault();
              jumpToSection(item.id);
            }}
          >
            <SectionGlyph id={item.id} />
            <span className="nav-item__main">{item.label}</span>
          </a>
        ))}
      </nav>

      <div className="settings__scroll" ref={scrollRef}>
        <div className="settings__col">
          <SettingsSection
            id="providers"
            title="Providers"
            description="Chorus drives the command line tools you already pay for. It starts the official CLIs and never stores or reads their credentials."
            action={
              <Button icon="plus" onClick={() => setAddingProvider(true)}>
                Add ACP provider
              </Button>
            }
            sectionRef={setSectionRef("providers")}
          >
            {providers.length === 0 ? (
              <EmptyState
                title="No providers configured"
                description="Add an Agent Client Protocol CLI or check your installation to start using Chorus."
                icon="sliders"
              >
                <Button variant="primary" icon="plus" onClick={() => setAddingProvider(true)}>
                  Add ACP provider
                </Button>
              </EmptyState>
            ) : (
              <div className="set-stack">
                {providers.map((entry) => (
                  <ProviderCard key={entry.profile.id} entry={entry} />
                ))}
              </div>
            )}
          </SettingsSection>

          <SettingsSection
            id="routing"
            title="Routing"
            description="For each tier, the first model with remaining quota and a free session slot wins. Reviewers use Plan mode on a different provider from the worker."
            sectionRef={setSectionRef("routing")}
          >
            {!ready ? (
              <PreferencesPlaceholder error={prefsError} onRetry={loadPreferences} />
            ) : (
              <RoutingTableEditor
                defaults={preferences.teamDefaults}
                providers={providers}
                busy={busy}
                onSave={(teamDefaults) =>
                  save({ teamDefaults }, "Could not save routing table", "Routing table saved")
                }
              />
            )}
          </SettingsSection>

          <SettingsSection
            id="team"
            title="Team defaults"
            description="Applied to every new team run. Individual runs can still override them at the plan gate."
            sectionRef={setSectionRef("team")}
          >
            {!ready ? (
              <PreferencesPlaceholder error={prefsError} onRetry={loadPreferences} />
            ) : (
              <TeamDefaults
                defaults={preferences.teamDefaults}
                providers={providers}
                busy={busy}
                onSave={(teamDefaults) =>
                  save({ teamDefaults }, "Could not save team defaults", "Team defaults saved")
                }
              />
            )}
          </SettingsSection>

          <SettingsSection
            id="preferences"
            title="Preferences"
            description="How the workspace looks, behaves, and what the transcript shows. Changes apply immediately."
            sectionRef={setSectionRef("preferences")}
          >
            {!ready ? (
              <PreferencesPlaceholder error={prefsError} onRetry={loadPreferences} />
            ) : (
              <PreferencesSection preferences={preferences} providers={providers} onSave={save} />
            )}
          </SettingsSection>

          <SettingsSection
            id="keybindings"
            title="Keybindings"
            description="Every command, the context it runs in, and the chord that triggers it. Bindings follow you across devices."
            sectionRef={setSectionRef("keybindings")}
          >
            {!ready ? (
              <PreferencesPlaceholder error={prefsError} onRetry={loadPreferences} />
            ) : (
              <KeybindingsSection preferences={preferences} busy={busy} onSave={save} />
            )}
          </SettingsSection>

          <SettingsSection
            id="maintenance"
            title="Maintenance"
            description="Server health, database size, and the threads and terminals still running. Nothing here is automatic: reclaiming is explicit."
            sectionRef={setSectionRef("maintenance")}
          >
            {!ready ? (
              <PreferencesPlaceholder error={prefsError} onRetry={loadPreferences} />
            ) : (
              <MaintenanceSection preferences={preferences} busy={busy} onSave={save} />
            )}
          </SettingsSection>

          <SettingsSection
            id="about"
            title="About"
            description="The version you are running and the open-source projects bundled with it."
            sectionRef={setSectionRef("about")}
          >
            <AboutSection />
          </SettingsSection>

          <SettingsSection
            id="remote"
            title="Remote access"
            description="Off by default. Turn it on to reach Chorus from a phone or another device over LAN or Tailscale."
            sectionRef={setSectionRef("remote")}
          >
            {!ready ? (
              <PreferencesPlaceholder error={prefsError} onRetry={loadPreferences} />
            ) : (
              <PairingSection
                remote={preferences.remote}
                savingRemote={busy}
                onSaveRemote={saveRemote}
              />
            )}
          </SettingsSection>
        </div>
      </div>

      {addingProvider && (
        <AddProviderDialog existingIds={existingIds} onClose={() => setAddingProvider(false)} />
      )}
    </div>
  );
}

function PreferencesPlaceholder({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry(): Promise<void>;
}) {
  if (error !== null) {
    return (
      <div className="notice notice--danger" role="alert">
        <Icon name="alert-circle" />
        <div className="device-error">
          <p>{error}</p>
          <Button variant="secondary" icon="refresh" onClick={() => void onRetry()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }
  return <p className="faint">Loading preferences…</p>;
}

function SectionGlyph({ id }: { id: SectionId }) {
  if (id === "team") return <Icon name="team" />;
  if (id === "preferences") return <Icon name="sliders" />;
  if (id === "keybindings") return <Icon name="settings" />;
  if (id === "maintenance") return <Icon name="refresh" />;
  if (id === "about") return <Icon name="info" />;
  if (id === "remote") return <Icon name="smartphone" />;
  const paths: Record<"providers" | "routing", ReactNode> = {
    providers: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
    routing: (
      <>
        <path d="m12 3 9 4.5-9 4.5-9-4.5z" />
        <path d="m3 12 9 4.5 9-4.5" />
        <path d="m3 16.5 9 4.5 9-4.5" />
      </>
    ),
  };
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[id]}
    </svg>
  );
}
