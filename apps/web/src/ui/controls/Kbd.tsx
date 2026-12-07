import { platformModifier } from "@/lib/keyboard";

import "./Kbd.css";

export function Kbd({ keys }: { keys: string }) {
  const modifier = platformModifier() === "Meta" ? "Cmd" : "Ctrl";
  return (
    <span className="keys" aria-hidden="true">
      {keys.split("+").map((key, index) => (
        <kbd key={index}>{key.toLowerCase() === "mod" ? modifier : key}</kbd>
      ))}
    </span>
  );
}
