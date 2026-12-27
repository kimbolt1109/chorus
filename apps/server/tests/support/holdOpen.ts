import { spawn } from "node:child_process";
import { once } from "node:events";

/** A program whose folder is `cwd`, which Windows then refuses to move. Returns what ends it early. */
export async function holdOpen(cwd: string, ms: number): Promise<() => Promise<void>> {
  const script = `console.log(1); setTimeout(() => process.exit(), ${ms})`;
  const holder = spawn(process.execPath, ["-e", script], { cwd });
  await once(holder.stdout, "data");
  return async () => {
    if (holder.exitCode !== null) return;
    const exited = once(holder, "exit");
    holder.kill();
    await exited;
  };
}
