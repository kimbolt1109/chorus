import type { ProviderEntry, TypedHandoff } from "@chorus/core";

import { Icon } from "@/ui/icons/Icon";

import { HandoffAge, HandoffAssignee, HandoffChips, HandoffRoute } from "./HandoffParts";

/** Work a specialist holds right now: who gave it to whom, the objective and the write boundary. */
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
            <li className="layers-row" key={handoff.id}>
              <span className="layers-glyph layers-glyph--live" aria-hidden="true">
                <Icon name="play" size="sm" />
              </span>
              <div className="layers-row__body">
                <HandoffRoute handoff={handoff} />
                <HandoffAssignee handoff={handoff} providers={providers} />
                <p className="layers-objective">{handoff.objective}</p>
                <HandoffChips handoff={handoff} />
              </div>
              <HandoffAge at={handoff.createdAt} now={now} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
