import type {
  RunOptions,
  RunResult,
  ToolName,
  ToolRunner,
} from "@/infrastructure/git-core/gitRunner.js";

export interface RecordedCall {
  args: readonly string[];
  options: RunOptions;
}

export interface FakeToolRunner extends ToolRunner {
  readonly calls: RecordedCall[];
}

type Reply = Partial<RunResult> | Error;

/** A ToolRunner that answers from `reply` and records every call; `installed: false` models a tool missing from PATH. */
export function fakeToolRunner(
  tool: ToolName,
  reply: (args: readonly string[], options: RunOptions) => Reply,
  installed = true,
): FakeToolRunner {
  const calls: RecordedCall[] = [];
  return {
    tool,
    calls,
    resolve: () => (installed ? `/fake/${tool}` : null),
    async run(args, options) {
      calls.push({ args, options });
      const answer = reply(args, options);
      if (answer instanceof Error) throw answer;
      return { stdout: "", stderr: "", code: 0, ...answer };
    },
  };
}
