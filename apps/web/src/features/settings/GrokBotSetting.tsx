import { GrokBotSwitch } from "@/features/layers/GrokBotSwitch";

/** The GrokBot switch in Settings, under Data and maintenance: the same preference as the Layers page. */
export function GrokBotSetting() {
  return (
    <div className="pref pref--single">
      <GrokBotSwitch
        id="settings-grokbot"
        label="GrokBot layers"
        description="Record each handoff from planner to specialist, check its write boundary and show the Layers page. Off, team runs still work and nothing is recorded."
      />
    </div>
  );
}
