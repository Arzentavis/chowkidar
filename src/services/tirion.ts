import {
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile
} from "@future-agi/omega-core";

export type WorkerResult =
  | { status: "done"; summary: string }
  | { status: "failed"; summary: string }
  /** The provider could not be reached. Nothing is wrong with the issue, so the step is worth repeating. */
  | { status: "unavailable"; summary: string };

export interface Worker {
  run(task: string, worktree: string): Promise<WorkerResult>;
}

export interface TirionOptions {
  command: string;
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
/** Omega's own limit is a backstop. Tirion should stop first, because it cleans up the processes it started. */
const BACKSTOP_MS = 60_000;

export function tirionArgs(options: Pick<TirionOptions, "timeoutSeconds" | "maxModelRequests">): string[] {
  return [
    // "-" reads the task from stdin, which is where Omega writes it.
    "--prompt", "-",
    "--access", "workspace",
    "--prompt-permission-mode", "fail-on-ask",
    "--no-subagents",
    "--timeout", String(options.timeoutSeconds),
    "--max-model-requests", String(options.maxModelRequests)
  ];
}

export class TirionWorker implements Worker {
  private readonly options: TirionOptions;

  constructor(options: TirionOptions) {
    this.options = options;
  }

  async run(task: string, worktree: string): Promise<WorkerResult> {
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
          args: tirionArgs(this.options),
          env,
          timeoutMs: this.options.timeoutSeconds * 1000 + BACKSTOP_MS
        }),
        sandbox: new LocalSandbox({ mode: "local", root: worktree, inheritEnv: false })
      });
      const finished = await supervisor.wait(session.id);
      return toWorkerResult(finished.result, finished.error);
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
  if (result.exitCode === 0) return { status: "done", summary: result.stdout.trim().slice(-1500) };
  if (result.exitCode === EXIT_UNREACHABLE) return { status: "unavailable", summary: "tirion could not reach its model provider" };
  if (result.timedOut || result.exitCode === EXIT_TIMED_OUT) return { status: "failed", summary: "tirion ran out of time" };
  return { status: "failed", summary: `tirion exited with code ${result.exitCode}: ${result.stderr.trim().slice(-500)}` };
}
