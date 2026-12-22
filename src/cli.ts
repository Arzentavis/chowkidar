#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CommandChecks } from "./checks.ts";
import { loadConfig } from "./config.ts";
import { loadSecrets } from "./env.ts";
import { logLine } from "./log-text.ts";
import { keepAwake } from "./night/keep-awake.ts";
import { preflight } from "./preflight.ts";
import { StepLog } from "./report/step-log.ts";
import { reportSummary } from "./report/summary.ts";
import { GitRepo } from "./services/git.ts";
import { GitHubClient } from "./services/github.ts";
import { sleep } from "./services/http.ts";
import { FileIssueMemory } from "./services/memory.ts";
import { SonarClient } from "./services/sonar.ts";
import { TirionWorker } from "./services/tirion.ts";
import type { Deps } from "./workflow/deps.ts";
import { takeLock } from "./workflow/lock.ts";
import { planNight, runNight } from "./workflow/night-run.ts";

const HELP = `Chowkidar fixes SonarQube issues overnight, one pull request per fix.

  chowkidar run              Carry on with an unfinished night, or start tonight's
      --hours <n>            Keep polling SonarQube until n hours have passed, for example 6.5
      --again                Start another run on the same date
  chowkidar preflight        Check the setup without touching any issue
  chowkidar report [night]   Show the counts of a night and where its report is (the newest by default)

  --config <file>            Use another config file from Chowkidar's folder (default: chowkidar.config.json)
`;

const HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNS = path.join(HOME, "runs");

function buildDeps(configFile: string, runId: string): Deps {
  const config = loadConfig(configFile, HOME);
  const secrets = loadSecrets(path.join(HOME, ".env"));
  const runDir = path.join(RUNS, runId);
  const tirion = new TirionWorker({ ...config.fixer, sessionFile: path.join(runDir, "tirion-sessions.json") });
  return {
    config,
    sonar: new SonarClient({ ...config.sonar, token: secrets.sonarToken }),
    github: new GitHubClient({ repository: config.github.repository, token: secrets.githubToken }),
    git: new GitRepo({
      allowedRoot: config.target.allowedRoot,
      repoPath: config.target.path,
      worktreeRoot: config.target.worktreeRoot,
      mainBranch: config.target.mainBranch,
      remoteUrl: `https://github.com/${config.github.repository}.git`,
      githubToken: secrets.githubToken
    }),
    worker: tirion,
    writer: tirion,
    checks: new CommandChecks(config.commands, config.target.worktreeRoot),
    memory: new FileIssueMemory(path.join(RUNS, "memory.jsonl"), config.sonar.projectKey),
    log: new StepLog(runDir),
    sleep,
    now: () => new Date(),
    retryBackoffMs: 30_000
  };
}

const MAX_HOURS = 24;
const HOUR_MS = 3_600_000;

function parseHours(text: string | undefined): number | null {
  if (text === undefined) return null;
  const hours = Number(text);
  if (hours > 0 && hours <= MAX_HOURS) return hours;
  throw new Error(`--hours must be a number above 0 and up to ${MAX_HOURS}, for example 6.5.`);
}

async function run(configFile: string, again: boolean, hours: number | null): Promise<number> {
  const until = hours === null ? null : new Date(Date.now() + hours * HOUR_MS);
  const release = takeLock(RUNS);
  const allowSleep = keepAwake(() => console.error("Windows could not be told to stay awake, so this PC may go to sleep."));
  try {
    let plan = planNight(RUNS, new Date(), again);
    if (plan === null) console.log("Tonight's run is already finished. Use --again to start another.");
    while (plan !== null) {
      const deps = buildDeps(configFile, plan.runId);
      await preflight(deps);
      const night = await runNight(plan, deps, RUNS, until);
      if (night.status === "stopped") return 1;
      // After finishing an older night, go on to tonight's.
      plan = plan.resume ? planNight(RUNS, new Date(), false) : null;
    }
    return 0;
  } finally {
    allowSleep();
    release();
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string", default: "chowkidar.config.json" },
      again: { type: "boolean", default: false },
      hours: { type: "string" },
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
      return run(values.config, values.again, parseHours(values.hours));
    case "preflight":
      await preflight(buildDeps(values.config, "preflight"));
      return 0;
    case "report":
      console.log(reportSummary(RUNS, argument));
      return 0;
    default:
      console.error(HELP);
      return 2;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  // The message can quote an answer from a server, so it is cleaned before it is shown.
  console.error(logLine(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
