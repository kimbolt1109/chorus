export function platformModifier(): "Control" | "Meta" {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "Meta" : "Control";
}

export function newThreadBinding(): "Mod+N" | "Mod+Alt+N" {
  const standalone =
    /\bElectron\//i.test(navigator.userAgent) || matchMedia("(display-mode: standalone)").matches;
  return standalone ? "Mod+N" : "Mod+Alt+N";
}
