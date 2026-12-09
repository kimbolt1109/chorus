import type { LayerStatus } from "@chorus/core";

import { layerNumber, orderedLayers } from "./layersModel";

/** The four layers in pipeline order: a health dot, how many are active, and the detail line. */
export function LayerCards({ layers }: { layers: readonly LayerStatus[] }) {
  return (
    <ol className="layers-stack" aria-label="The four layers">
      {orderedLayers(layers).map((layer) => (
        <li className="layers-card layers-layer" key={layer.layer}>
          <div className="layers-layer__top">
            <span className="layers-eyebrow">Layer {layerNumber(layer.layer)}</span>
            <span className="layers-state">
              <span
                className={layer.healthy ? "layers-dot layers-dot--ok" : "layers-dot"}
                aria-hidden="true"
              />
              {layer.healthy ? "Healthy" : "Needs attention"}
            </span>
          </div>
          <h2 className="layers-layer__name">{layer.label}</h2>
          <p className="layers-layer__count">
            <span className="layers-bignum">{layer.activeCount.toLocaleString("en-US")}</span>
            <span className="layers-layer__unit">active</span>
          </p>
          <p className="layers-layer__detail">{layer.detail}</p>
        </li>
      ))}
    </ol>
  );
}
