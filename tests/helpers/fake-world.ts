import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { parseConfig, type Config } from "../../src/config.ts";
import { StepLog } from "../../src/report/step-log.ts";
import type { GitApi } from "../../src/services/git.ts";
import type { GitHubApi, PullRequest } from "../../src/services/github.ts";
import { FileIssueMemory } from "../../src/services/memory.ts";
import type { SonarApi } from "../../src/services/sonar.ts";
import type { Worker, WorkerResult, Writer } from "../../src/services/tirion.ts";
import type { QueuedIssue } from "../../src/types.ts";
import type { DiffEvidence } from "../../src/verifier/rules.ts";
import type { Deps } from "../../src/workflow/deps.ts";

export function testConfig(): Config {
  const file = new URL("../../chowkidar.config.json", import.meta.url);
  const config = parseConfig(JSON.parse(readFileSync(file, "utf8")), tmpdir());
  // The real limits change from night to night, so the tests bring their own.
  Object.assign(config.limits, { maxIssuesPerNight: 10, maxFilesChanged: 3, maxLinesChanged: 80, stopAfterConsecutiveRejections: 3 });
  return config;
}

export function testIssue(number: number, overrides: Partial<QueuedIssue> = {}): QueuedIssue {
  return {
    key: `AZISSUE-0000000${number}`,
    rule: "typescript:S1128",
    message: "Remove this unused import of 'x'.",
    file: `src/file${number}.ts`,
    line: 3,
    ...overrides
  };
}

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "chowkidar-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

export interface Scenario {
  issues: QueuedIssue[];
  worker?: WorkerResult;
  diff?: DiffEvidence;
  /** The changed file in full. Only asked for in folders that are open to mechanical rules. */
  texts?: { before: string; after: string };
  testsPass?: boolean;
  /** Gate per kind of pull request. Null means the analysis never arrives. */
  fixGate?: string | null;
  revertGate?: string | null;
  sameRuleIssues?: number;
  /** The issue's status before the fix, and on main after a merge. */
  statusBefore?: string;
  statusAfterMerge?: string;
  mainMoves?: boolean;
  revertConflicts?: boolean;
  /** How many of the issues are open at each poll. After the last number, all of them are. */
  openAtPoll?: number[];
  /** Polls that fail, counted from 1. */
  failingPolls?: number[];
  /** What the model answers when it is asked to reword the report. Without it the model is down. */
  wording?: string;
  /** Stops forever at this point, so a test can kill the process there. */
  hangAt?: "poll" | "worker" | "after_merge" | "writer";
}

export interface Effect {
  type: "workspace" | "workspace_removed" | "reset" | "worker" | "push" | "pr_opened" | "pr_closed" | "merged" | "tests" | "poll" | "writer";
  [detail: string]: unknown;
}

/**
 * GitHub, SonarQube, git and tirion, faked. All it knows is a file of effects, so it outlives a killed process
 * just as the real services do.
 */
export class FakeWorld {
  readonly dir: string;
  scenario: Scenario;
  private readonly file: string;
  private time = Date.parse("2026-12-22T22:00:00Z");

  constructor(dir: string, scenario: Scenario) {
    this.dir = dir;
    this.scenario = scenario;
    this.file = path.join(dir, "effects.jsonl");
  }

  effects(type?: Effect["type"]): Effect[] {
    if (!existsSync(this.file)) return [];
    const all = readFileSync(this.file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Effect);
    return type === undefined ? all : all.filter((effect) => effect.type === type);
  }

  record(effect: Effect): void {
    appendFileSync(this.file, `${JSON.stringify(effect)}\n`);
  }

  deps(runId: string): Deps {
    return {
      config: testConfig(),
      sonar: this.sonar,
      github: this.github,
      git: this.git,
      worker: this.worker,
      writer: this.writer,
      checks: {
        setup: async () => {},
        test: (worktree) => {
          this.record({ type: "tests", worktree });
          const passed = this.scenario.testsPass ?? true;
          return Promise.resolve({ passed, summary: passed ? "exit code 0" : "exit code 1" });
        }
      },
      memory: new FileIssueMemory(path.join(this.dir, "memory.jsonl"), "project"),
      log: new StepLog(path.join(this.dir, runId), () => new Date(this.time), () => {}),
      sleep: (ms) => {
        this.time += ms;
        return Promise.resolve();
      },
      now: () => new Date(this.time),
      retryBackoffMs: 0
    };
  }

  private hang(): Promise<never> {
    return new Promise(() => {
      setInterval(() => {}, 1000);
    });
  }

  private mainSha(): string {
    return (this.effects("merged").at(-1)?.sha as string | undefined) ?? "main-0";
  }

  private pullRequestOf(effect: Effect): PullRequest {
    const merge = this.effects("merged").find((item) => item.number === effect.number);
    const closed = this.effects("pr_closed").some((item) => item.number === effect.number);
    return {
      number: effect.number as number,
      url: `https://github.example/pull/${String(effect.number)}`,
      state: merge !== undefined || closed ? "closed" : "open",
      merged: merge !== undefined,
      headSha: `head-${String(effect.branch)}`,
      mergeSha: (merge?.sha as string | undefined) ?? null
    };
  }

  private opened(prNumber: number): Effect {
    const effect = this.effects("pr_opened").find((item) => item.number === prNumber);
    if (effect === undefined) throw new Error(`No pull request ${prNumber}`);
    return effect;
  }

  private readonly git: GitApi = {
    fetchMain: () => {
      const moved = this.scenario.mainMoves === true && this.effects("pr_opened").length > 0;
      return Promise.resolve(moved ? "main-moved" : this.mainSha());
    },
    createWorkspace: (_baseSha, name) => {
      const number = this.effects("workspace").filter((effect) => effect.name === name).length + 1;
      this.record({ type: "workspace", name });
      return Promise.resolve({ worktree: `${name}-${number}`, branch: `chowkidar/${name}-${number}` });
    },
    resetWorkspace: (worktree, baseSha) => {
      this.record({ type: "reset", worktree, baseSha });
      return Promise.resolve();
    },
    diff: (worktree) => {
      const issue = this.scenario.issues.find((item) => worktree.includes(item.key.slice(-8)));
      return Promise.resolve(this.scenario.diff ?? { files: [issue?.file ?? ""], linesChanged: 1, addedLines: [] });
    },
    texts: (_worktree, _baseSha, file) => Promise.resolve({ file, before: null, after: null, ...this.scenario.texts }),
    commitAll: (workspace) => Promise.resolve(`head-${workspace.branch}`),
    push: (_worktree, _headSha, branch) => {
      this.record({ type: "push", branch });
      return Promise.resolve();
    },
    isAncestor: () => Promise.resolve(true),
    revertCommit: (_worktree, sha) =>
      Promise.resolve(this.scenario.revertConflicts === true ? null : `head-chowkidar/revert-${sha.slice(0, 10)}`),
    removeWorkspace: ({ worktree }) => {
      this.record({ type: "workspace_removed", worktree });
      return Promise.resolve();
    }
  };

  private readonly github: GitHubApi = {
    findPullRequest: (branch) => {
      const effect = this.effects("pr_opened").findLast((item) => item.branch === branch);
      return Promise.resolve(effect === undefined ? null : this.pullRequestOf(effect));
    },
    createPullRequest: ({ branch, base }) => {
      const effect: Effect = { type: "pr_opened", number: this.effects("pr_opened").length + 1, branch, base };
      this.record(effect);
      return Promise.resolve(this.pullRequestOf(effect));
    },
    pullRequest: (prNumber) => Promise.resolve(this.pullRequestOf(this.opened(prNumber))),
    merge: async (prNumber, _headSha, title, message) => {
      const sha = `merge-${prNumber}`;
      this.record({ type: "merged", number: prNumber, sha, title, message });
      if (this.scenario.hangAt === "after_merge") await this.hang();
      return { status: "merged", sha };
    },
    closePullRequest: (prNumber, comment) => {
      this.record({ type: "pr_closed", number: prNumber, comment });
      return Promise.resolve();
    },
    deleteBranch: () => Promise.resolve()
  };

  private readonly sonar: SonarApi = {
    openIssues: async () => {
      this.record({ type: "poll" });
      if (this.scenario.hangAt === "poll") await this.hang();
      const number = this.effects("poll").length;
      if (this.scenario.failingPolls?.includes(number)) throw new Error("SonarQube is down");
      return this.scenario.issues.slice(0, this.scenario.openAtPoll?.[number - 1] ?? this.scenario.issues.length);
    },
    issue: (key) => {
      const issue = this.scenario.issues.find((item) => item.key === key);
      if (issue === undefined) return Promise.resolve(null);
      const merged = this.effects("merged").some((effect) => String(effect.message).includes(key));
      const status = merged ? (this.scenario.statusAfterMerge ?? "FIXED") : (this.scenario.statusBefore ?? "OPEN");
      return Promise.resolve({ ...issue, status });
    },
    pullRequest: (prNumber) => {
      const branch = String(this.opened(prNumber).branch);
      const gate = branch.includes("/revert-") ? this.scenario.revertGate : this.scenario.fixGate;
      return Promise.resolve(gate === null ? null : { commit: `head-${branch}`, gateStatus: gate ?? "OK" });
    },
    countPullRequestIssues: () => Promise.resolve(this.scenario.sameRuleIssues ?? 0),
    latestMainCommit: () => Promise.resolve(this.mainSha())
  };

  private readonly writer: Writer = {
    write: async (prompt) => {
      this.record({ type: "writer", prompt });
      if (this.scenario.hangAt === "writer") await this.hang();
      if (this.scenario.wording === undefined) throw new Error("no model");
      return this.scenario.wording;
    }
  };

  private readonly worker: Worker = {
    run: async (task) => {
      this.record({ type: "worker", file: /^File: (.*)$/m.exec(task)?.[1] });
      if (this.scenario.hangAt === "worker") await this.hang();
      return this.scenario.worker ?? { status: "done", summary: "Removed the import." };
    }
  };
}
