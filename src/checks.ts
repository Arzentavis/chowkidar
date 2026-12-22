import type { Config } from "./config.ts";
import { childEnv } from "./env.ts";
import { outputTail, runCommand, type CommandResult } from "./services/process.ts";
import type { TestEvidence } from "./types.ts";
import type { ProjectChecks } from "./workflow/deps.ts";

/** Runs the target repo's own setup and test commands, as written in the config file. */
export class CommandChecks implements ProjectChecks {
  private readonly commands: Config["commands"];

  constructor(commands: Config["commands"]) {
    this.commands = commands;
  }

  async setup(worktree: string): Promise<void> {
    if (this.commands.setup === null) return;
    const result = await this.run(this.commands.setup, worktree);
    if (result.timedOut || result.exitCode !== 0) throw new Error(`The setup command failed: ${outputTail(result)}`);
  }

  async test(worktree: string): Promise<TestEvidence> {
    const result = await this.run(this.commands.test, worktree);
    if (result.timedOut) return { passed: false, summary: "the test command ran out of time" };
    return { passed: result.exitCode === 0, summary: `exit code ${result.exitCode}\n${outputTail(result)}` };
  }

  private run(command: string, cwd: string): Promise<CommandResult> {
    return runCommand(command, [], { cwd, env: { ...childEnv(), CI: "true" }, timeoutMs: this.commands.timeoutMs, shell: true });
  }
}
