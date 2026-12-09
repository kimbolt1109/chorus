import { useId } from "react";

export interface UrielMarkProps {
  /** Width and height in CSS pixels. */
  size?: number;
  /** Hide it from assistive technology, for when the word "Uriel" sits beside it. */
  decorative?: boolean;
  className?: string;
}

const FLAME =
  "M50 13C58 27 74 40 74 60C74 75 63 86 50 86C37 86 26 75 26 60C26 49 32 41 38 35C38 44 42 50 47 52C45 38 46 25 50 13Z";
const CORE = "M50 50C56 58 62 63 62 70C62 77 57 82 50 82C43 82 38 77 38 70C38 64 43 58 50 50Z";
/** At 32 px and below the flame is drawn larger, as the small Windows icons are. */
const SMALL_SIZE = 32;
const SMALL_FLAME = "translate(50 49.5) scale(1.14) translate(-50 -49.5)";

/** The Uriel logo: a gold flame with a blue-white core on a navy tile (`public/uriel.svg`). */
export function UrielMark({ size = 28, decorative = false, className }: UrielMarkProps) {
  const id = `uriel${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "Uriel"}
      aria-hidden={decorative ? true : undefined}
      focusable="false"
      data-uriel-mark=""
    >
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1B2742" />
          <stop offset="1" stopColor="#0E1526" />
        </linearGradient>
        <radialGradient id={`${id}-glow`} cx="0.5" cy="0.82" r="0.62">
          <stop offset="0" stopColor="#2F6FD0" stopOpacity="0.55" />
          <stop offset="1" stopColor="#2F6FD0" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}-flame`} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#EE9C34" />
          <stop offset="1" stopColor="#FFEAA8" />
        </linearGradient>
        <linearGradient id={`${id}-core`} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#B9D1FF" />
          <stop offset="1" stopColor="#FFFFFF" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" rx="23" fill={`url(#${id}-bg)`} />
      <rect width="100" height="100" rx="23" fill={`url(#${id}-glow)`} />
      <g transform={size <= SMALL_SIZE ? SMALL_FLAME : undefined}>
        <path d={FLAME} fill={`url(#${id}-flame)`} />
        <path d={CORE} fill={`url(#${id}-core)`} />
      </g>
    </svg>
  );
}
