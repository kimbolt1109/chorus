import { useGrokBot } from "./useGrokBot";

const LAYER_LINES: readonly { name: string; text: string }[] = [
  { name: "Chief of Staff", text: "plans the goal and routes each task to a model." },
  { name: "Specialists", text: "do the work, each inside a write boundary." },
  { name: "Execution runtime", text: "gives every task its own worktree and checkpoints." },
  { name: "Connectors", text: "reach Claude, Codex, OpenCode and the other tools." },
];

/** What GrokBot does, said calmly, with the way to turn it on. */
export function LayersOff({ onTurnedOn }: { onTurnedOn(): void }) {
  const grokBot = useGrokBot();
  return (
    <section className="layers-card layers-off" aria-labelledby="layers-off-h">
      <h2 className="layers-block__head" id="layers-off-h">
        GrokBot is off
      </h2>
      <p className="layers-prose">
        GrokBot hands each team task from a planner to a specialist through a typed handoff, then
        checks that the specialist only touched the files it was allowed to. While it is off, team
        runs work as before and nothing here is recorded.
      </p>
      <ul className="layers-bullets">
        {LAYER_LINES.map((line) => (
          <li key={line.name}>
            <strong>{line.name}</strong> {line.text}
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="layers-btn layers-btn--primary"
        disabled={!grokBot.canChange}
        onClick={() => {
          void grokBot.set(true).then((saved) => {
            if (saved) onTurnedOn();
          });
        }}
      >
        Turn on
      </button>
    </section>
  );
}
