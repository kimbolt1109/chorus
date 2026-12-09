import { Card } from "@/ui/display/Card";
import { Icon } from "@/ui/icons/Icon";

import "./About.css";

/** The version bundled into this build; `apps/web/package.json` owns it and Vite writes it in. */
export const APP_VERSION: string = __URIEL_VERSION__;

interface Attribution {
  name: string;
  license: "MIT" | "Apache-2.0" | "BSD-3-Clause";
  url: string;
  use: string;
}

/** Curated attributions for the open-source work shipped inside Chorus. */
export const ATTRIBUTIONS: readonly Attribution[] = [
  { name: "React", license: "MIT", url: "https://github.com/facebook/react", use: "Interface" },
  {
    name: "Vite",
    license: "MIT",
    url: "https://github.com/vitejs/vite",
    use: "Build and dev server",
  },
  { name: "Shiki", license: "MIT", url: "https://github.com/shikijs/shiki", use: "Highlighting" },
  {
    name: "xterm.js",
    license: "MIT",
    url: "https://github.com/xtermjs/xterm.js",
    use: "Terminal",
  },
  { name: "Zod", license: "MIT", url: "https://github.com/colinhacks/zod", use: "Schemas" },
  { name: "ws", license: "MIT", url: "https://github.com/websockets/ws", use: "Streams" },
  {
    name: "node-pty",
    license: "MIT",
    url: "https://github.com/microsoft/node-pty",
    use: "Pseudo terminals",
  },
  {
    name: "Tauri",
    license: "MIT",
    url: "https://github.com/tauri-apps/tauri",
    use: "Desktop shell",
  },
  {
    name: "Electron",
    license: "MIT",
    url: "https://github.com/electron/electron",
    use: "Desktop shell (zip build)",
  },
  {
    name: "Node.js",
    license: "MIT",
    url: "https://github.com/nodejs/node",
    use: "Server runtime",
  },
];

/** Chorus version and the curated open-source licenses bundled with it. */
export function AboutSection() {
  return (
    <div className="about">
      <Card>
        <div className="about__head">
          <span className="about__mark" aria-hidden="true">
            <Icon name="sparkles" size="lg" />
          </span>
          <div>
            <h3>Uriel</h3>
            <p className="faint">
              Version <span className="num">{APP_VERSION}</span>
            </p>
          </div>
        </div>
        <p className="muted">
          Drives the command line coding agents you already pay for. It never stores or reads their
          credentials.
        </p>
      </Card>

      <div className="about__licenses" aria-label="Open-source licenses">
        <h3>Open-source licenses</h3>
        <ul>
          {ATTRIBUTIONS.map((entry) => (
            <li key={entry.name}>
              <span className="about__name">{entry.name}</span>
              <span className="faint">{entry.use}</span>
              <span className="spacer" />
              <span className="about__license">{entry.license}</span>
              <a
                className="about__link"
                href={entry.url}
                target="_blank"
                rel="noreferrer noopener"
                aria-label={entry.name + " on GitHub"}
              >
                <Icon name="external-link" size="sm" />
              </a>
            </li>
          ))}
        </ul>
        <p className="faint">
          These attributions are curated by hand. The full license text for each project ships with
          its package.
        </p>
      </div>
    </div>
  );
}
