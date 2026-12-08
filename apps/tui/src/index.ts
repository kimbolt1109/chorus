import { renderDotSpriteBraille } from "@chorus/core";

export function formatUrielBanner(): string {
  const [top, bottom] = renderDotSpriteBraille("uriel");
  return `${top}  URIEL\n${bottom}  Archangel Multi-Agent Orchestrator`;
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll("\\", "/")}`) {
  process.stdout.write(`${formatUrielBanner()}\n`);
}
