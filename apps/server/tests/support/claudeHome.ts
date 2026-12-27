import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  readClaudeConfigFiles,
  type Environment,
} from "@/infrastructure/providers/claudeMcp/claudeConfigFiles.js";
import {
  readOwnedServers,
  type ClaudeOwnedServer,
} from "@/infrastructure/providers/claudeMcp/claudeOwnedServers.js";
import type { ClaudePluginServer } from "@/infrastructure/providers/claudeMcp/claudePluginServers.js";

/** A made-up home of a Claude Code user, with a project beside it. */
export class ClaudeHome {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "uriel-claude-home-")));
  readonly home = join(this.root, "home");
  readonly project = join(this.root, "project");
  env: Environment = {
    USERPROFILE: this.home,
    HOME: this.home,
    ProgramFiles: join(this.root, "programs"),
  };

  constructor() {
    mkdirSync(this.home);
    mkdirSync(join(this.project, ".git"), { recursive: true });
  }

  put(path: string, content: unknown): string {
    const file = join(this.root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    return file;
  }

  /** What `.claude.json` holds; `project` is kept under the project's folder as the CLI does. */
  configure(global: object, project: object = {}): void {
    const key = this.project.replaceAll("\\", "/");
    this.put("home/.claude.json", { ...global, projects: { [key]: project } });
  }

  async read(
    folder = this.project,
    plugins: ClaudePluginServer[] = [],
  ): Promise<ClaudeOwnedServer[] | null> {
    const files = await readClaudeConfigFiles(folder, this.env);
    if (files === null) return null;
    return readOwnedServers({ files, plugins, env: this.env, platform: process.platform });
  }

  remove(): void {
    rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
