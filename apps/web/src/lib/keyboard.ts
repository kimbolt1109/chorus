export function platformModifier(): "Control" | "Meta" {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "Meta" : "Control";
}

export function newThreadBinding(): "Mod+N" | "Mod+Alt+N" {
  const standalone =
    /\bElectron\//i.test(navigator.userAgent) || matchMedia("(display-mode: standalone)").matches;
  return standalone ? "Mod+N" : "Mod+Alt+N";
}

/**
 * Whether a React key event came from inside its own handler element. React
 * bubbles synthetic events through the component tree, so a dialog or menu
 * portaled to the body still reaches handlers on its React ancestors; those
 * handlers must ignore it. A handler that itself lives inside a dialog still
 * accepts the dialog's own events.
 */
export function isOwnKeyEvent(event: { currentTarget: EventTarget; target: EventTarget }): boolean {
  const { currentTarget, target } = event;
  if (!(currentTarget instanceof Element) || !(target instanceof Element)) return false;
  if (!currentTarget.contains(target)) return false;
  const dialog = target.closest("dialog");
  return dialog === null || dialog.contains(currentTarget);
}
