/** A command that runs `source` in a fresh Node process, for tests that need a scripted child. */
export function nodeScript(source: string): { command: string; args: string[] } {
  return { command: process.execPath, args: ["-e", source] };
}
