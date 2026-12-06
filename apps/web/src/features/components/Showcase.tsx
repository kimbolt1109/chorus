import { useState, type ReactNode } from "react";

import { Link } from "@/features/routing/Link";
import { Button } from "@/ui/controls/Button";
import { IconButton } from "@/ui/controls/IconButton";
import { Input } from "@/ui/controls/Input";
import { Kbd } from "@/ui/controls/Kbd";
import { Pill } from "@/ui/controls/Pill";
import { Select } from "@/ui/controls/Select";
import { Tabs } from "@/ui/controls/Tabs";
import { Badge } from "@/ui/display/Badge";
import { Card } from "@/ui/display/Card";
import { EmptyState } from "@/ui/display/EmptyState";
import { Meter } from "@/ui/display/Meter";
import { ProviderBadge } from "@/ui/display/ProviderBadge";
import { Spinner } from "@/ui/display/Spinner";
import { Icon } from "@/ui/icons/Icon";
import { Dialog } from "@/ui/overlays/Dialog";
import { Toast, type ToastMessage } from "@/ui/overlays/Toast";
import { Tooltip } from "@/ui/overlays/Tooltip";
import { useToast } from "@/ui/overlays/useToast";

import "./Showcase.css";

const buttonVariants = ["primary", "secondary", "ghost", "danger", "danger-solid"] as const;
const states = [
  { label: "Default" },
  { label: "Hover", className: "is-hover" },
  { label: "Pressed", className: "is-active" },
  { label: "Focus", className: "is-focus" },
  { label: "Disabled", disabled: true },
  { label: "Loading", loading: true },
];

const toastSamples: ToastMessage[] = [
  { kind: "info", title: "Copied", message: "Path copied to the clipboard." },
  { kind: "success", title: "Run ready to merge", message: "All 7 tasks passed review." },
  {
    kind: "warning",
    title: "Approval needed",
    message: "The replay harness wants to run a command.",
  },
  { kind: "danger", title: "Codex session ended", message: "The CLI exited with code 1." },
];

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="spec__row">
      <span className="spec__label">{label}</span>
      <div className="spec__items">{children}</div>
    </div>
  );
}

export function Showcase({ theme, toggleTheme }: { theme: "dark" | "light"; toggleTheme(): void }) {
  const [tab, setTab] = useState("diff");
  const [dialog, setDialog] = useState(false);
  const [pill, setPill] = useState(false);
  const [iconPressed, setIconPressed] = useState(true);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const notify = useToast();

  return (
    <>
      <header className="sheet__bar">
        <Link className="sheet__back" href="/">
          <Icon name="arrow-left" size="sm" /> Workspace
        </Link>
        <IconButton
          icon={theme === "dark" ? "moon" : "sun"}
          label={"Switch to " + (theme === "dark" ? "light" : "dark") + " theme"}
          onClick={toggleTheme}
        />
      </header>
      <main className="sheet" aria-label="Studio components" tabIndex={-1}>
        <h1>Studio components</h1>
        <section aria-labelledby="components-buttons">
          <h2 id="components-buttons">Buttons and keys</h2>
          <div className="spec">
            {buttonVariants.map((variant) => (
              <Row key={variant} label={variant}>
                {states.map(({ label, ...props }) => (
                  <div className="spec__cell" key={label}>
                    <Button variant={variant} icon="plus" {...props}>
                      {props.loading ? "Working…" : "Continue"}
                    </Button>
                    <small>{label}</small>
                  </div>
                ))}
              </Row>
            ))}
            <Row label="Sizes">
              <Button>32 px</Button>
              <Button size="lg">36 px</Button>
              <Button size="touch">44 px</Button>
              <div className="spec__block">
                <Button block>Full width</Button>
              </div>
            </Row>
            <Row label="Icon buttons">
              <IconButton icon="panel-right" label="Default" />
              <IconButton icon="panel-right" label="Hover" className="is-hover" />
              <IconButton icon="panel-right" label="Pressed" className="is-active" />
              <IconButton icon="panel-right" label="Keyboard focus" className="is-focus" />
              <IconButton icon="panel-right" label="Disabled" disabled />
              <IconButton
                icon="panel-right"
                label="Toggle panel"
                aria-pressed={iconPressed}
                onClick={() => setIconPressed(!iconPressed)}
              />
              <IconButton icon="menu" label="Filled" variant="filled" />
              <IconButton icon="arrow-up" label="Send" variant="send" />
              <IconButton icon="stop" label="Stop" variant="stop" />
              <IconButton icon="menu" label="Touch size" size="touch" />
            </Row>
            <Row label="Keyboard">
              <Button icon="search">
                Search or jump to
                <Kbd keys="Mod+K" />
              </Button>
              <Button variant="primary">
                Continue
                <Kbd keys="Enter" />
              </Button>
              <Button variant="ghost">
                Cancel
                <Kbd keys="Esc" />
              </Button>
            </Row>
          </div>
        </section>
        <section aria-labelledby="components-inputs">
          <h2 id="components-inputs">Fields and selection</h2>
          <div className="spec">
            <Row label="Pill">
              <Pill detail="high" chevron>
                opus-5.5
              </Pill>
              <Pill chevron className="is-hover">
                Hover
              </Pill>
              <Pill chevron className="is-active">
                Pressed
              </Pill>
              <Pill chevron className="is-focus">
                Focus
              </Pill>
              <div className="stack">
                <Pill
                  chevron
                  aria-expanded={pill}
                  aria-controls="pill-demo"
                  onClick={() => setPill(!pill)}
                >
                  Permission mode
                </Pill>
                <div id="pill-demo" hidden={!pill}>
                  <Badge>Ask</Badge>
                </div>
              </div>
              <Pill plan>Plan</Pill>
              <Pill disabled>Disabled</Pill>
            </Row>
            <Row label="Input">
              <Input
                label="Project path"
                defaultValue="C:/work/chorus"
                mono
                help="Absolute path to the workspace."
              />
              <Input
                label="Search"
                icon="search"
                placeholder="Find a project"
                hint={<Kbd keys="Mod+K" />}
              />
              <Input label="Hover" className="is-hover" placeholder="Find a project" />
              <Input label="Focus" className="is-focus" defaultValue="chorus" />
              <Input label="Invalid path" defaultValue="chorus" error="Enter an absolute path." />
              <Input label="Disabled path" defaultValue="C:/work/chorus" disabled />
            </Row>
            <Row label="Select">
              <Select label="Provider" defaultValue="codex">
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
                <option value="agy">Antigravity</option>
              </Select>
              <Select label="Keyboard focus" className="is-focus">
                <option>Ask</option>
                <option>Plan</option>
              </Select>
              <Select label="Unavailable provider" disabled>
                <option>Replay</option>
              </Select>
            </Row>
          </div>
        </section>
        <section aria-labelledby="components-state">
          <h2 id="components-state">Identity and state</h2>
          <div className="spec">
            <Row label="Badge">
              <Badge>Idle</Badge>
              <Badge variant="accent">Running</Badge>
              <Badge variant="success">Merged</Badge>
              <Badge variant="warning">Needs approval</Badge>
              <Badge variant="danger">Failed</Badge>
              <Badge variant="outline">Queued</Badge>
              <Badge mono>chorus/ws-backpressure</Badge>
            </Row>
            <Row label="Provider badge">
              <ProviderBadge provider="claude" model="opus-5.5" />
              <ProviderBadge provider="codex" />
              <ProviderBadge provider="agy" quiet />
              <ProviderBadge provider="replay" large />
              <ProviderBadge provider="acp" />
              <ProviderBadge provider="claude" markOnly />
              <ProviderBadge provider="codex" markOnly />
              <ProviderBadge provider="agy" markOnly />
              <ProviderBadge provider="replay" markOnly />
            </Row>
            <Row label="Meter">
              <div className="spec__meter">
                <Meter label="Claude" value={62} windowLabel="5h window" reset="resets in 1h 48m" />
              </div>
              <div className="spec__meter">
                <Meter
                  label="Antigravity"
                  value={84}
                  windowLabel="Gemini pool"
                  reset="resets in 3h 12m"
                />
              </div>
              <div className="spec__meter">
                <Meter
                  label="Codex"
                  value={96}
                  windowLabel="Weekly"
                  reset="resets Thu 09:00"
                  thick
                />
              </div>
            </Row>
            <Row label="Spinner">
              <Spinner label="Loading" />
              <span>Loading</span>
            </Row>
          </div>
        </section>
        <section aria-labelledby="components-surfaces">
          <h2 id="components-surfaces">Cards, tabs and empty states</h2>
          <div className="spec">
            <Row label="Card">
              <Card title="Connection">
                <p>WebSocket connected</p>
              </Card>
              <Card title="Flat" variant="flat">
                <p>Shared workspace</p>
              </Card>
              <Card variant="inset">
                <code className="mono">pnpm run test</code>
              </Card>
              <Card variant="dashed">
                <p>No files added</p>
              </Card>
            </Row>
            <Row label="Tabs">
              <div className="spec__tabs">
                <Tabs
                  label="Right panel"
                  value={tab}
                  onChange={setTab}
                  items={[
                    { id: "diff", label: "Diff", count: 3, panel: <p>3 changed files</p> },
                    { id: "files", label: "Files", panel: <p>Project files</p> },
                    { id: "terminal", label: "Terminal", panel: null, disabled: true },
                  ]}
                />
              </div>
            </Row>
            <Row label="Empty state">
              <EmptyState
                icon="thread"
                title="Start a new thread"
                description="Choose a project and a coding agent."
              >
                <Link className="sheet__back" href="/">
                  Open workspace
                </Link>
              </EmptyState>
            </Row>
          </div>
        </section>
        <section aria-labelledby="components-overlays">
          <h2 id="components-overlays">Toast, dialog and tooltip</h2>
          <div className="spec">
            <Row label="Toast">
              {toastSamples
                .filter(({ title }) => !dismissed.includes(title))
                .map((message) => (
                  <Toast
                    key={message.title}
                    {...message}
                    autoDismiss={false}
                    dismiss={() => setDismissed([...dismissed, message.title])}
                    actions={
                      message.kind === "warning" ? (
                        <Button onClick={() => setDismissed([...dismissed, message.title])}>
                          Later
                        </Button>
                      ) : undefined
                    }
                  />
                ))}
              <Button
                onClick={() => {
                  setDismissed([]);
                  notify({ title: "Copied", message: "Path copied to the clipboard." });
                }}
              >
                Show a toast
              </Button>
            </Row>
            <Row label="Dialog">
              <Button onClick={() => setDialog(true)}>Open dialog</Button>
            </Row>
            <Row label="Tooltip">
              <Tooltip
                content={
                  <>
                    Diff panel
                    <Kbd keys="Mod+Shift+D" />
                  </>
                }
              >
                <IconButton icon="panel-right" label="Show diff panel" />
              </Tooltip>
            </Row>
          </div>
        </section>
      </main>
      {dialog && (
        <Dialog
          title="Revoke this device?"
          description="Pixel 9 will be signed out and must pair again with a new code."
          onDismiss={() => setDialog(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(false)}>
                Cancel
                <Kbd keys="Esc" />
              </Button>
              <Button
                variant="danger-solid"
                onClick={() => {
                  setDialog(false);
                  notify({ kind: "success", title: "Device revoked" });
                }}
              >
                Revoke device
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
