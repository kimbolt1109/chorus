import type { AcpFlavor, ProviderProfile } from "@chorus/core";
import { useState, type FormEvent } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Switch } from "@/ui/controls/Switch";
import { Dialog } from "@/ui/overlays/Dialog";
import { useToast } from "@/ui/overlays/useToast";

/** Dialog to register a custom ACP provider profile via providers.saveProfile. */
export function AddProviderDialog({
  existingIds,
  onClose,
}: {
  existingIds: ReadonlySet<string>;
  onClose(): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const [label, setLabel] = useState("");
  const [flavor, setFlavor] = useState<AcpFlavor>("generic");
  const [binaryPath, setBinaryPath] = useState("");
  const [launchArgs, setLaunchArgs] = useState("acp");
  const [lean, setLean] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmedLabel = label.trim();
    if (trimmedLabel === "") {
      setError("Enter a name for this provider.");
      return;
    }
    const baseSlug =
      trimmedLabel
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "acp-agent";
    let id = baseSlug;
    let suffix = 2;
    while (existingIds.has(id)) {
      id = `${baseSlug}-${suffix}`;
      suffix += 1;
    }

    const args = launchArgs
      .trim()
      .split(/\s+/)
      .filter((token) => token !== "");

    const profile: ProviderProfile = {
      id,
      kind: "acp",
      label: trimmedLabel,
      flavor,
      binaryPath: binaryPath.trim() === "" ? null : binaryPath.trim(),
      ...(flavor === "generic" && args.length > 0 ? { launchArgs: args } : {}),
      enabled: true,
      lean,
      maxConcurrentSessions: 2,
    };

    setSaving(true);
    setError(null);
    try {
      await client.call("providers.saveProfile", { profile });
      toast({ kind: "success", title: `${trimmedLabel} added` });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save provider.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      title="Add ACP provider"
      description="Register any Agent Client Protocol CLI (for example OpenCode) or a second account."
      onDismiss={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="add-acp-provider-form"
            variant="primary"
            loading={saving}
            loadingLabel="Adding…"
          >
            Add provider
          </Button>
        </>
      }
    >
      <form
        id="add-acp-provider-form"
        className="stack"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <Input
          label="Name"
          placeholder="OpenCode"
          value={label}
          error={error ?? undefined}
          onChange={(event) => {
            setLabel(event.target.value);
            if (error) setError(null);
          }}
        />
        <Select
          label="ACP flavor"
          value={flavor}
          onChange={(event) => setFlavor(event.target.value as AcpFlavor)}
        >
          <option value="generic">Generic ACP</option>
          <option value="opencode">OpenCode</option>
          <option value="agy">Antigravity (agy)</option>
        </Select>
        <Input
          label="Executable path (optional)"
          mono
          placeholder="Auto-detect on PATH"
          value={binaryPath}
          onChange={(event) => setBinaryPath(event.target.value)}
        />
        {flavor === "generic" && (
          <Input
            label="Launch arguments"
            mono
            placeholder="acp"
            help="Arguments placed after the executable to enter ACP mode."
            value={launchArgs}
            onChange={(event) => setLaunchArgs(event.target.value)}
          />
        )}
        <Switch
          label="Lean profile"
          description="Skip personal hooks, plugins and skills."
          checked={lean}
          onChange={setLean}
        />
      </form>
    </Dialog>
  );
}
