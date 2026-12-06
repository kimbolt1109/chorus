import "./Kbd.css";

export function Kbd({ keys }: { keys: string }) {
  const modifier = /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "Cmd" : "Ctrl";
  return (
    <span className="keys" aria-hidden="true">
      {keys.split("+").map((key, index) => (
        <kbd key={index}>{key === "Mod" ? modifier : key}</kbd>
      ))}
    </span>
  );
}
