import type { OrchestrationTopologySnapshot } from "@chorus/core";

import { DotCharacter } from "@/ui/display/DotCharacter";

import { connectorSprite } from "./assignees";

type Connector = OrchestrationTopologySnapshot["connectedConnectors"][number];

/** Layer 4 up close: each tool GrokBot can reach, with its dot character and whether it is ready. */
export function ConnectorsCard({ connectors }: { connectors: readonly Connector[] }) {
  const connected = connectors.filter((connector) => connector.connected).length;
  return (
    <section className="layers-card layers-block" aria-labelledby="layers-connectors-h">
      <h2 className="layers-block__head" id="layers-connectors-h">
        Connectors
        <span className="layers-block__note">
          {connected} of {connectors.length} connected
        </span>
      </h2>
      {connectors.length === 0 ? (
        <p className="layers-muted">No tool is set up yet. Add one in Settings.</p>
      ) : (
        <ul className="layers-connectors">
          {connectors.map((connector) => (
            <li className="layers-connector" key={connector.profileId}>
              <DotCharacter sprite={connectorSprite(connector.sprite)} size={32} decorative />
              <span className="layers-connector__body">
                <span className="layers-connector__name">{connector.label}</span>
                <span className="layers-state layers-state--sub">
                  <span
                    className={
                      connector.connected
                        ? "layers-dot layers-dot--ok"
                        : "layers-dot layers-dot--off"
                    }
                    aria-hidden="true"
                  />
                  {connector.connected ? "Connected" : "Not connected"}
                </span>
              </span>
              {connector.readOnlyCapable && (
                <span
                  className="layers-chip"
                  title="Can take a review seat: it runs in plan mode and cannot change files"
                >
                  Read-only
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
