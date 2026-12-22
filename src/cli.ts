#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CommandChecks } from "./checks.ts";
import { loadConfig } from "./config.ts";
import { loadSecrets } from "./env.ts";
import { preflight } from "./preflight.ts";
import { StepLog } from "./report/step-log.ts";
import { GitRepo } from "./services/git.ts";
import { GitHubClient } from "./services/github.ts";
import { sleep } from "./services/http.ts";
import { FileIssueMemory } from "./services/memory.ts";
import { SonarClient } from "./services/sonar.ts";
import { TirionWorker } from "./services/tirion.ts";
import type { Deps } from "./workflow/deps.ts";
import { takeLock } from "./workflow/lock.ts";
import { REPORT_FILE, nightIds, planNight, runNight } from "./workflow/night-run.ts";

const HELP = `Chowkidar fixes SonarQube issues overnight, one pull request per fix.

  chowkidar run [--again]    Carry on with an unfinished night, or start tonight's
  chowkidar preflight        Check the setup without touching any issue
  chowkidar report [night]   Print a morning report (the newest one by default)

  --config <file>            Use another config file (default: chowkidar.config.json)
`;

const HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = path.join(HOME, "runs");

function buildDeps(configFile: string, runId: string): Deps {
  const config = loadConfig(configFile);
  const secrets = loadSecrets(path.join(HOME, ".env"));
  const runDir = path.join(RUNS, runId);
  return {
    config,
    sonar: new SonarClient({ baseUrl: config.sonar.baseUrl, projectKey: config.sonar.projectKey, token: secrets.sonarToken }),
    github: new GitHubClient({ repository: config.github.repository, token: secrets.githubToken }),
    git: new GitRepo({
      repoPath: config.target.path,
      worktreeRoot: config.target.worktreeRoot,
      mainBranch: config.target.mainBranch,
      remoteUrl: `https://github.com/${config.github.repository}.git`,
      githubToken: secrets.githubToken
    }),
    worker: new TirionWorker({ ...config.fixer, sessionFile: path.join(runDir, "tirion-sessions.json") }),
    checks: new CommandChecks(config.commands),
    memory: new FileIssueMemory(path.join(RUNS, "memory.jsonl"), config.sonar.projectKey),
    log: new StepLog(runDir),
    sleep,
    now: () => new Date(),
    retryBackoffMs: 30_000
  };
}

async function run(configFile: string, again: boolean): Promise<number> {
  const release = takeLock(RUNS);
  try {
    let plan = planNight(RUNS, new Date(), again);
    if (plan === null) console.log("Tonight's run is already finished. Use --again to start another.");
    while (plan !== null) {
      const deps = buildDeps(configFile, plan.runId);
      await preflight(deps);
      const night = await runNight(plan, deps, RUNS);
      if (night.status === "stopped") return 1;
      // After finishing an older night, go on to tonight's.
      plan = plan.resume ? planNight(RUNS, new Date(), false) : null;
    }
    return 0;
  } finally {
    release();
  }
}

function report(runId: string | undefined): number {
  const id = runId ?? nightIds(RUNS).at(-1);
  if (id === undefined || !nightIds(RUNS).includes(id)) {
    console.error(id === undefined ? "There are no runs yet." : `There is no run called ${id}.`);
    return 1;
  }
  console.log(readFileSync(path.join(RUNS, id, REPORT_FILE), "utf8"));
  return 0;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string", default: path.join(HOME, "chowkidar.config.json") },
      again: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false }
    }
  });
  const [command, argument] = positionals;
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  switch (command) {
    case "run":
      return run(values.config, values.again);
    case "preflight":
      await preflight(buildDeps(values.config, "preflight"));
      return 0;
    case "report":
      return report(argument);
    default:
      console.error(HELP);
      return 2;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
