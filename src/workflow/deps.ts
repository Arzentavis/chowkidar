import type { Config } from "../config.ts";
import type { StepLog } from "../report/step-log.ts";
import type { GitApi } from "../services/git.ts";
import type { GitHubApi } from "../services/github.ts";
import type { Sleep } from "../services/http.ts";
import type { IssueMemory } from "../services/memory.ts";
import type { SonarApi } from "../services/sonar.ts";
import type { Worker, Writer } from "../services/tirion.ts";
import type { TestEvidence } from "../types.ts";

export interface ProjectChecks {
  /** Installs what the tests need. It throws on failure, because that is not the fix's fault. */
  setup(worktree: string): Promise<void>;
  test(worktree: string): Promise<TestEvidence>;
}

/** Everything the agents reach the outside world through. Tests swap these for fakes. */
export interface Deps {
  config: Config;
  sonar: SonarApi;
  github: GitHubApi;
  git: GitApi;
  worker: Worker;
  /** The model that may reword the report. */
  writer: Writer;
  checks: ProjectChecks;
  memory: IssueMemory;
  log: StepLog;
  sleep: Sleep;
  now: () => Date;
  /** Wait between attempts when a step fails for an outside reason, such as the network. */
  retryBackoffMs: number;
}
