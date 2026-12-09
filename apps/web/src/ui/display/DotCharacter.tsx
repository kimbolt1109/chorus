import {
  DOT_SPRITES,
  DOT_SPRITE_GRID_SIZE,
  dotSpritePoints,
  type DotSpriteId,
  type DotSpriteState,
} from "@chorus/core";
import type { CSSProperties } from "react";

import "./DotCharacter.css";

export type DotCharacterSize = "xs" | "sm" | "md" | "lg";

export interface DotCharacterProps {
  sprite: DotSpriteId;
  state?: DotSpriteState;
  size?: DotCharacterSize | number;
  label?: string;
  decorative?: boolean;
  className?: string;
}

const VIEW_SIZE = 24;
const GRID_SPAN = 13.2;
const GRID_STEP = GRID_SPAN / (DOT_SPRITE_GRID_SIZE - 1);
const GRID_OFFSET = (VIEW_SIZE - GRID_SPAN) / 2;

function toSvgCoord(index: number): number {
  return Number((GRID_OFFSET + index * GRID_STEP).toFixed(2));
}

export function DotCharacter({
  sprite,
  state = "idle",
  size = "md",
  label,
  decorative = false,
  className,
}: DotCharacterProps) {
  const spec = DOT_SPRITES[sprite];
  const points = dotSpritePoints(sprite, state);
  const sizeClass = typeof size === "string" ? `dot-char--${size}` : undefined;
  const style = {
    "--dot-char-from": spec.gradient[0],
    "--dot-char-to": spec.gradient[1],
    "--dot-char-dot": spec.dotColor,
    "--dot-char-eye": spec.eyeColor,
    ...(typeof size === "number" ? { "--dot-char-size": `${size}px` } : undefined),
  } as CSSProperties;

  return (
    <span
      className={["dot-char", sizeClass, className].filter(Boolean).join(" ")}
      data-sprite={sprite}
      data-state={state}
      style={style}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : (label ?? spec.label)}
      aria-hidden={decorative ? "true" : undefined}
    >
      <svg
        className="dot-char__svg"
        viewBox={`0 0 ${VIEW_SIZE} ${VIEW_SIZE}`}
        aria-hidden="true"
        focusable="false"
      >
        {points.map((point) => (
          <circle
            key={`${point.x}-${point.y}-${point.kind}`}
            className={`dot-char__dot dot-char__dot--${point.kind}`}
            cx={toSvgCoord(point.x)}
            cy={toSvgCoord(point.y)}
            r={point.kind === "eye" ? 0.92 : 0.86}
          />
        ))}
      </svg>
    </span>
  );
}
