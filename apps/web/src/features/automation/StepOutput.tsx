import { useState } from "react";

import { Button } from "@/ui/controls/Button";
import { CodeBlock } from "@/ui/display/CodeBlock";

/** The lines a failing command prints last usually say why, so those show without a click. */
const LINES_SHOWN = 12;

/** What a command step printed before it failed: its last lines, with the rest one click away. */
export function StepOutput({ stepId, output }: { stepId: string; output: string }) {
  const [all, setAll] = useState(false);
  const lines = output.trimEnd().split(/\r?\n/);
  const shown = all ? lines : lines.slice(-LINES_SHOWN);
  return (
    <div className="stack" role="group" aria-label={`Output of ${stepId}`}>
      <CodeBlock label={`${stepId}, end of its output`} code={shown.join("\n")} />
      {shown.length < lines.length && (
        <div>
          <Button variant="ghost" onClick={() => setAll(true)}>
            Show all {lines.length} lines
          </Button>
        </div>
      )}
    </div>
  );
}
