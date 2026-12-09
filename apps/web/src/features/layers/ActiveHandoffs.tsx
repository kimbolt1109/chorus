import type { ProviderEntry, TypedHandoff } from "@chorus/core";

import { ChiefMessage } from "./HandoffThread";

/** Work a specialist holds right now: the Chief's message with the objective and the write boundary. */
export function ActiveHandoffs({
  handoffs,
  providers,
  now,
}: {
  handoffs: readonly TypedHandoff[];
  providers: readonly ProviderEntry[];
  now: number;
}) {
  return (
    <section className="layers-card layers-block" aria-labelledby="layers-active-h">
      <h2 className="layers-block__head" id="layers-active-h">
        Active handoffs
        <span className="layers-block__note">{handoffs.length} running</span>
      </h2>
      {handoffs.length === 0 ? (
        <p className="layers-muted">
          Nothing is handed off right now. A handoff shows up here while a specialist works on a
          team task.
        </p>
      ) : (
        <ul className="layers-list">
          {handoffs.map((handoff) => (
            <li className="layers-thread" key={handoff.id}>
              <ChiefMessage handoff={handoff} providers={providers} now={now} live />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
