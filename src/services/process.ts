import { spawn, type ChildProcessByStdio } from "node:child_process";
import path from "node:path";
import type { Readable } from "node:stream";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface CommandOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** Set only for command lines from the config file, such as `npm test`, which need a shell on Windows. */
  shell?: boolean;
}

const MAX_OUTPUT = 1_000_000;

const KILL_GRACE_MS = 5000;

/** Stops a process and everything it started. Killing only the parent leaves test runners alive on Windows. */
function killTree(child: ChildProcessByStdio<null, Readable, Readable>): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    const taskkill = path.join(process.env.SystemRoot ?? String.raw`C:\Windows`, "System32", "taskkill.exe");
    spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
  } else {
    process.kill(-child.pid, "SIGKILL");
  }
  // If a grandchild survives, it keeps the output pipes open and the command would never count as finished.
  setTimeout(() => {
    child.kill("SIGKILL");
    child.stdout.destroy();
    child.stderr.destroy();
  }, KILL_GRACE_MS).unref();
}

/** Runs a command and resolves with its result. It rejects only when the command could not be started. */
export function runCommand(command: string, args: readonly string[], options: CommandOptions): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: options.shell ?? false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-MAX_OUTPUT);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_OUTPUT);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, stdout, stderr, timedOut });
    });
  });
}

/** The last lines of a command's output, short enough for a log or a report. */
export function outputTail(result: CommandResult, lines = 12): string {
  return `${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).slice(-lines).join("\n").slice(-1500);
}
