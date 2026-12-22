import { StringDecoder } from "node:string_decoder";

/** A mouse event the app acts on. Rows and columns are one-based, as terminals report them. */
export interface MouseInput {
  readonly kind: "click" | "wheelUp" | "wheelDown";
  readonly row: number;
  readonly col: number;
}

// eslint-disable-next-line no-control-regex
const REPORT = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
// eslint-disable-next-line no-control-regex
const UNFINISHED = /\x1b\[(?:<[\d;]*)?$/;

/** Clicks are on unless `APP_TUI_MOUSE` turns them off. */
export function detectMouse(env: NodeJS.ProcessEnv): boolean {
  const asked = (env.APP_TUI_MOUSE ?? "").trim().toLowerCase();
  return !(asked === "0" || asked === "false" || asked === "off" || asked === "no");
}

function toMouseInput(button: number, col: number, row: number): MouseInput | null {
  // Shift, Alt and Ctrl are bits 4, 8 and 16; they do not change what the button was.
  const plain = button & ~(4 | 8 | 16);
  if (plain === 0) return { kind: "click", row, col };
  if (plain === 64) return { kind: "wheelUp", row, col };
  if (plain === 65) return { kind: "wheelDown", row, col };
  return null;
}

/**
 * Takes mouse reports out of terminal input and returns what is left for the key parser, which would
 * otherwise type them into the prompt. A report split across two reads is held until it is whole.
 */
export function createMouseFilter(
  onMouse: (input: MouseInput) => void,
): (chunk: Buffer | string) => string {
  const decoder = new StringDecoder("utf8");
  let held = "";
  return (chunk) => {
    const text = held + (typeof chunk === "string" ? chunk : decoder.write(chunk));
    const rest = text.replace(REPORT, (_all, button: string, col: string, row: string, end) => {
      const input = end === "M" ? toMouseInput(Number(button), Number(col), Number(row)) : null;
      if (input !== null) onMouse(input);
      return "";
    });
    held = UNFINISHED.exec(rest)?.[0] ?? "";
    return rest.slice(0, rest.length - held.length);
  };
}
