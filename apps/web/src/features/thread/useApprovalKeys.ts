import type { RequestOption } from "@chorus/core";
import { useEffect, useRef } from "react";

import { useShortcut } from "@/features/palette/useShortcut";
import { platformModifier } from "@/lib/keyboard";

type OptionKind = RequestOption["kind"];

/** A key pressed sooner than this after a card appears was meant for something else. */
const KEY_GRACE_MS = 500;

const KEYS = {
  allow_once: "Y",
  allow_always: "A",
  reject_once: "N",
} satisfies Partial<Record<OptionKind, string>>;

/** On a Mac, Option writes letters (Option+A is an a with a ring), so the chord cannot be used. */
function canUseChordWhileTyping(): boolean {
  return platformModifier() !== "Meta";
}

/** How a decision's keys read in its button's tooltip and to assistive tech. */
export function approvalKeyHint(
  kind: OptionKind,
): { text: string; keyShortcuts: string } | undefined {
  if (kind === "reject_always") return undefined;
  const key = KEYS[kind];
  return canUseChordWhileTyping()
    ? { text: `${key}, or Alt+${key} while typing`, keyShortcuts: `${key} Alt+${key}` }
    : { text: key, keyShortcuts: key };
}

/**
 * Answers the approval on screen from the keyboard. The bare letters act only while no text field
 * has focus, nor while the owner goes on typing into one that has just gone, so a letter of a
 * message can never be a decision; the Alt chords also work from the composer. A decision that is null has no key.
 */
export function useApprovalKeys(
  active: boolean,
  decisions: {
    allowOnce: (() => void) | null;
    allowAlways: (() => void) | null;
    rejectOnce: (() => void) | null;
  },
): void {
  const readyAt = useRef(Number.POSITIVE_INFINITY);
  useEffect(() => {
    readyAt.current = active ? performance.now() + KEY_GRACE_MS : Number.POSITIVE_INFINITY;
  }, [active]);
  const isReady = () => performance.now() >= readyAt.current;

  useDecisionKey(KEYS.allow_once, active ? decisions.allowOnce : null, isReady);
  useDecisionKey(KEYS.allow_always, active ? decisions.allowAlways : null, isReady);
  useDecisionKey(KEYS.reject_once, active ? decisions.rejectOnce : null, isReady);
}

function useDecisionKey(key: string, decide: (() => void) | null, isReady: () => boolean): void {
  const run = () => decide?.();
  const options = { enabled: decide !== null, when: isReady };
  useShortcut(key, run, { ...options, decides: true });
  const isChord = canUseChordWhileTyping();
  useShortcut("Alt+" + key, run, {
    ...options,
    global: isChord,
    decides: !isChord,
    allowInModal: false,
  });
}
