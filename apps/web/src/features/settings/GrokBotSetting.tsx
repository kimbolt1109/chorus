import { GrokBotSwitch } from "@/features/layers/GrokBotSwitch";
import { Card } from "@/ui/display/Card";

/** The GrokBot switch among the team settings: the same preference as the Layers page. */
export function GrokBotSetting() {
  return (
    <Card>
      <GrokBotSwitch
        id="settings-grokbot"
        label="GrokBot layers"
        description="Record each handoff from planner to specialist, check its write boundary and show the Layers page. Off, team runs still work and nothing is recorded."
      />
    </Card>
  );
}
