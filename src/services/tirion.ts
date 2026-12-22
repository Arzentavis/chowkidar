import {
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile,
  type SubagentSessionRecord
} from "@future-agi/omega-core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanText } from "../log-text.ts";

export type WorkerResult =
  | { status: "done"; summary: string }
  /** Tirion ended with an error by itself. It may still have left a good change behind. */
  | { status: "failed"; summary: string }
  /** Omega had to kill tirion. Something it started may still be writing, so whatever it left cannot be trusted. */
  | { status: "killed"; summary: string }
  /** The provider could not be reached. Nothing is wrong with the issue, so the step is worth repeating. */
  | { status: "unavailable"; summary: string };

export interface Worker {
  run(task: string, worktree: string): Promise<WorkerResult>;
}

/** Answers a prompt with text and touches nothing. It throws when there is no answer. */
export interface Writer {
  write(prompt: string): Promise<string>;
}

export interface TirionOptions {
  command: string;
  /** The model and effort for fixes. Null leaves the choice to tirion's own settings. */
  model: string | null;
  effort: string | null;
  timeoutSeconds: number;
  maxModelRequests: number;
  sessionFile: string;
}

/**
 * Omega gives a worker only PATH, TEMP and a few system variables. Tirion also needs these to find its own settings
 * and sign-in on Windows. They are named one by one, so no token can slip through.
 */
const PASSED_VARIABLES = [
  "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "ProgramFiles",
  "ProgramFiles(x86)", "SystemDrive", "ComSpec", "PATHEXT", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
  // The folder that holds a Claude plan's sign-in, when it is not the default one. It is a path, not a secret.
  "CLAUDE_CONFIG_DIR"
];

/** Tirion's exit codes: 75 means the provider was unreachable after retries, 143 that its --timeout expired. */
const EXIT_UNREACHABLE = 75;
const EXIT_TIMED_OUT = 143;
/**
 * What tirion's documentation says it prints when the plan's allowance is used up or the provider fails. It exits with 1
 * then, the same code as for a fix that did not work out, so only the words tell the two apart.
 */
const PROVIDER_TROUBLE = new RegExp(
  [
    "quota exhausted", "out of quota", "limit is reached", "usage limit reached", "usage_limit_reached", "API usage limits",
    "service didn.t take the request", "service at capacity", "The request to the provider failed",
    "The provider.s reply stopped early", "Claude Code stopped before it answered", "gave up after \\d+ reconnect attempts"
  ].join("|"),
  "i"
);
/** Omega's own limit is a backstop. Tirion should stop first, because it cleans up the processes it started. */
const BACKSTOP_MS = 60_000;

export function tirionArgs(options: Pick<TirionOptions, "model" | "effort" | "timeoutSeconds" | "maxModelRequests">): string[] {
  return [
    // "-" reads the task from stdin, which is where Omega writes it.
    "--prompt", "-",
    "--access", "workspace",
    "--prompt-permission-mode", "fail-on-ask",
    "--no-subagents",
    "--timeout", String(options.timeoutSeconds),
    "--max-model-requests", String(options.maxModelRequests),
    ...(options.model === null ? [] : ["--build-base-model", options.model]),
    ...(options.effort === null ? [] : ["--reasoning-effort", options.effort])
  ];
}

const WRITER_TIMEOUT_SECONDS = 180;

/** For rewording the report: every tool is denied, so tirion can only answer. */
export function tirionWriterArgs(): string[] {
  return [
    "--prompt", "-",
    "--access", "manual",
    "--prompt-permission-mode", "fail-on-ask",
    "--deny-tool", "*",
    "--no-subagents",
    "--timeout", String(WRITER_TIMEOUT_SECONDS),
    "--max-model-requests", "3"
  ];
}

export class TirionWorker implements Worker, Writer {
  private readonly options: TirionOptions;

  constructor(options: TirionOptions) {
    this.options = options;
  }

  async run(task: string, worktree: string): Promise<WorkerResult> {
    const { result, error } = await this.start(task, worktree, tirionArgs(this.options), this.options.timeoutSeconds);
    return toWorkerResult(result, error);
  }

  async write(prompt: string): Promise<string> {
    // An empty folder, so there is nothing of yours to read even by accident.
    const folder = mkdtempSync(path.join(tmpdir(), "chowkidar-report-"));
    try {
      const { result, error } = await this.start(prompt, folder, tirionWriterArgs(), WRITER_TIMEOUT_SECONDS);
      const outcome = toWorkerResult(result, error);
      if (result === undefined || outcome.status !== "done") throw new Error(outcome.summary);
      return result.stdout;
    } finally {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  private async start(task: string, root: string, args: string[], timeoutSeconds: number): Promise<SubagentSessionRecord> {
    const env = Object.fromEntries(
      PASSED_VARIABLES.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))
    ) as Record<string, string>;
    const supervisor = new SubagentSupervisor({
      store: new FileSubagentSessionStore(this.options.sessionFile),
      supervisorId: "chowkidar-fixer"
    });
    try {
      // Marks a worker session that a killed Chowkidar left behind as failed.
      await supervisor.sweepStaleSessions("Chowkidar was restarted");
      const session = await supervisor.start({
        task,
        profile: createShellSubagentProfile({
          id: "tirion-fixer",
          name: "Tirion fixer",
          runtime: "code-agent",
          command: this.options.command,
          args,
          env,
          timeoutMs: timeoutSeconds * 1000 + BACKSTOP_MS
        }),
        sandbox: new LocalSandbox({ mode: "local", root, inheritEnv: false })
      });
      return await supervisor.wait(session.id);
    } finally {
      supervisor.dispose();
    }
  }
}

export function toWorkerResult(
  result: { exitCode: number; stdout: string; stderr: string; timedOut: boolean } | undefined,
  error: string | undefined
): WorkerResult {
  if (result === undefined) return { status: "failed", summary: `tirion did not start: ${error ?? "unknown error"}` };
  if (result.exitCode === 0) return { status: "done", summary: cleanText(result.stdout).trim().slice(-1500) };
  if (result.exitCode === EXIT_UNREACHABLE) return { status: "unavailable", summary: "tirion could not reach its model provider" };
  const trouble = cleanText(result.stderr).split("\n").findLast((line) => PROVIDER_TROUBLE.test(line));
  if (trouble !== undefined && !result.timedOut) {
    return { status: "unavailable", summary: `tirion's model provider is not available: ${trouble.trim().slice(0, 300)}` };
  }
  if (result.timedOut) return { status: "killed", summary: "tirion ran out of time and had to be stopped" };
  if (result.exitCode === EXIT_TIMED_OUT) return { status: "failed", summary: "tirion ran out of time" };
  return { status: "failed", summary: `tirion exited with code ${result.exitCode}: ${cleanText(result.stderr).trim().slice(-500)}` };
}
