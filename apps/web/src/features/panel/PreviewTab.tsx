import type { LocalPreviewSession, RpcResult } from "@chorus/core";
import { useEffect, useRef, useState } from "react";

import { addComposerReference } from "@/features/thread/composerDraftBus";
import type { RpcClient } from "@/lib/rpc/createRpcClient";
import { readSessionToken } from "@/lib/rpc/sessionToken";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { EmptyState } from "@/ui/display/EmptyState";
import { Icon } from "@/ui/icons/Icon";
import { useToast } from "@/ui/overlays/useToast";

import { canUseIsolatedPreview, previewFrame, previewSource } from "./previewIsolation";
import "./PreviewTab.css";

type LocalServer = RpcResult<"preview.listLocalServers">[number];

type Preset = "fill" | "desktop" | "tablet" | "phone";

const PRESETS: Record<Preset, { label: string; width: number | null; height: number | null }> = {
  fill: { label: "Fill", width: null, height: null },
  desktop: { label: "Desktop 1280×800", width: 1280, height: 800 },
  tablet: { label: "Tablet 768×1024", width: 768, height: 1024 },
  phone: { label: "Phone 390×844", width: 390, height: 844 },
};

const ZOOMS = ["75", "100", "125"] as const;
type Zoom = (typeof ZOOMS)[number];

const DEFAULT_URL = "http://127.0.0.1:5173/";

/** Hosts one loopback dev server through the proxy, with viewport presets and annotations. */
export function PreviewTab({
  threadId,
  client,
  active,
}: {
  threadId: string | null;
  client: RpcClient;
  active: boolean;
}) {
  const toast = useToast();
  const [url, setUrl] = useState(DEFAULT_URL);
  const [servers, setServers] = useState<LocalServer[]>([]);
  const [detecting, setDetecting] = useState(false);
  const [opening, setOpening] = useState(false);
  const [session, setSession] = useState<LocalPreviewSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset>("fill");
  const [rotated, setRotated] = useState(false);
  const [zoom, setZoom] = useState<Zoom>("100");
  const [scheme, setScheme] = useState<"dark" | "light">("dark");
  const [reloadKey, setReloadKey] = useState(0);
  const [connectionState, setConnectionState] = useState(client.state);
  const [annotating, setAnnotating] = useState(false);
  const [selector, setSelector] = useState("");
  const [note, setNote] = useState("");
  const detectedRef = useRef(false);
  const sessionRef = useRef<LocalPreviewSession | null>(null);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => client.onStateChange(setConnectionState), [client]);

  useEffect(() => {
    return () => {
      const current = sessionRef.current;
      if (current !== null) {
        void client.call("preview.close", { sessionId: current.id }).catch(() => undefined);
      }
    };
  }, [client]);

  useEffect(() => {
    if (!active || connectionState !== "open" || detectedRef.current) return;
    detectedRef.current = true;
    void detect();
  }, [active, client, connectionState]);

  async function detect() {
    setDetecting(true);
    try {
      const found = await client.call("preview.listLocalServers", {});
      setServers(found);
      const first = found[0];
      if (first !== undefined) setUrl((current) => (current === DEFAULT_URL ? first.url : current));
    } catch (reason) {
      toast({
        kind: "warning",
        title: "Could not detect local servers",
        message: reason instanceof Error ? reason.message : "Enter the URL yourself.",
      });
    } finally {
      setDetecting(false);
    }
  }

  const pageHostname = window.location.hostname;

  async function open() {
    const target = url.trim();
    if (target === "") return;
    setOpening(true);
    setError(null);
    try {
      const next = await client.call("preview.open", { url: target });
      const previous = session;
      if (!canUseIsolatedPreview(next, pageHostname)) {
        // Without a usable dedicated origin, prime the same-host cookie first.
        await primePreviewCookie(next);
      }
      setSession(next);
      setReloadKey(0);
      if (previous !== null) {
        void client.call("preview.close", { sessionId: previous.id }).catch(() => undefined);
      }
    } catch (reason) {
      setSession(null);
      setError(reason instanceof Error ? reason.message : "The local preview could not be opened.");
    } finally {
      setOpening(false);
    }
  }

  function closePreview() {
    const current = session;
    if (current === null) return;
    setSession(null);
    setReloadKey(0);
    void client.call("preview.close", { sessionId: current.id }).catch(() => undefined);
  }

  /** An authenticated load sets the proxy's HttpOnly cookie so the iframe can fetch its assets. */
  async function primePreviewCookie(target: LocalPreviewSession) {
    try {
      await fetch(previewSource(target), {
        headers: { authorization: "Bearer " + readSessionToken() },
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch {
      // The iframe surfaces the proxy's own error page when the cookie could not be set.
    }
  }

  function attachAnnotation() {
    if (threadId === null || note.trim() === "") return;
    addComposerReference(threadId, {
      kind: "preview_annotation",
      url: session?.targetOrigin ?? url.trim(),
      viewport: PRESETS[preset].label,
      ...(selector.trim() === "" ? {} : { selector: selector.trim() }),
      note: note.trim(),
    });
    toast({ kind: "success", title: "Annotation added to composer" });
    setSelector("");
    setNote("");
    setAnnotating(false);
  }

  const presetSpec = PRESETS[preset];
  const scale = Number(zoom) / 100;
  const width = presetSpec.width;
  const height = presetSpec.height;
  const frameWidth = width === null ? "100%" : rotated ? (height ?? width) : width;
  const frameHeight = height === null ? 480 : rotated ? (width ?? height) : height;
  const frame = session === null ? null : previewFrame(session, pageHostname, reloadKey === 0);

  return (
    <div className="panel__preview">
      <div className="panel__tools">
        <Input
          label="Preview URL"
          mono
          icon="external-link"
          placeholder={DEFAULT_URL}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void open();
          }}
        />
        <Button
          variant="ghost"
          icon="refresh"
          loading={detecting}
          loadingLabel="Detecting…"
          disabled={detecting || connectionState !== "open"}
          onClick={() => void detect()}
        >
          Detect local servers
        </Button>
        <Button
          variant="primary"
          icon="play"
          loading={opening}
          loadingLabel="Opening…"
          disabled={opening || url.trim() === "" || connectionState !== "open"}
          onClick={() => void open()}
        >
          Open
        </Button>
      </div>

      {servers.length > 0 && (
        <div className="preview__servers" role="list" aria-label="Local servers">
          {servers.map((server) => (
            <button
              type="button"
              className="file"
              key={server.port}
              aria-current={server.url === url}
              onClick={() => setUrl(server.url)}
            >
              <Icon name="terminal" size="sm" />
              <span className="path mono truncate">{server.url}</span>
              <span className="faint truncate">{server.label}</span>
            </button>
          ))}
        </div>
      )}

      {error !== null && (
        <div className="notice notice--danger" role="alert">
          <Icon name="alert-circle" />
          <p>{error}</p>
        </div>
      )}

      <div className="panel__tools preview__viewport-tools">
        <div className="seg panel__layout-seg" role="group" aria-label="Viewport">
          {(Object.keys(PRESETS) as Preset[]).map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={preset === key}
              onClick={() => setPreset(key)}
            >
              {PRESETS[key].label}
            </button>
          ))}
        </div>
        <IconButton
          icon="rotate-ccw"
          label="Rotate"
          aria-pressed={rotated}
          disabled={preset === "fill"}
          onClick={() => setRotated((value) => !value)}
        />
        <Select label="Zoom" value={zoom} onChange={(event) => setZoom(event.target.value as Zoom)}>
          {ZOOMS.map((value) => (
            <option value={value} key={value}>
              {value}%
            </option>
          ))}
        </Select>
        <div className="seg panel__layout-seg" role="group" aria-label="Color scheme">
          <button type="button" aria-pressed={scheme === "dark"} onClick={() => setScheme("dark")}>
            Dark
          </button>
          <button
            type="button"
            aria-pressed={scheme === "light"}
            onClick={() => setScheme("light")}
          >
            Light
          </button>
        </div>
        <IconButton
          icon="refresh"
          label="Reload preview"
          disabled={session === null}
          onClick={() => setReloadKey((n) => n + 1)}
        />
        <IconButton
          icon="x"
          label="Close preview"
          disabled={session === null}
          onClick={closePreview}
        />
      </div>

      {frame === null ? (
        <EmptyState
          title="No local preview open"
          description="Enter a loopback URL and open it to render the dev server here."
          icon="external-link"
        />
      ) : (
        <div className="preview__stage">
          <iframe
            key={`${session?.id ?? ""}:${reloadKey}`}
            className="preview__frame"
            title="Local preview"
            src={frame.src}
            sandbox={frame.sandbox}
            style={{
              width: frameWidth,
              height: frameHeight,
              ...(scale === 1 ? {} : { transform: `scale(${scale})` }),
              colorScheme: scheme,
            }}
          />
        </div>
      )}

      {threadId !== null && session !== null && (
        <div className="preview__annotate">
          <Button
            variant="ghost"
            icon="info"
            aria-expanded={annotating}
            onClick={() => setAnnotating((value) => !value)}
          >
            Annotate for thread
          </Button>
          {annotating && (
            <div className="preview__annotate-form">
              <Input
                label="Area or selector"
                mono
                placeholder="#hero or .checkout"
                value={selector}
                onChange={(event) => setSelector(event.target.value)}
              />
              <label className="field">
                <span className="field__label">Annotation</span>
                <textarea
                  className="preview__note"
                  aria-label="Annotation note"
                  rows={3}
                  placeholder="What should change in this view?"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <div className="preview__annotate-actions">
                <Button variant="ghost" onClick={() => setAnnotating(false)}>
                  Cancel
                </Button>
                <Button variant="primary" disabled={note.trim() === ""} onClick={attachAnnotation}>
                  Attach to thread
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
