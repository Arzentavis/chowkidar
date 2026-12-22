import { childEnv } from "./env.ts";
import { HttpError } from "./services/http.ts";
import { outputTail, runCommand } from "./services/process.ts";
import type { Deps } from "./workflow/deps.ts";

/** Something only a person can put right. Any other error may be an outage, which watch mode waits out. */
export class SetupError extends Error {
  override readonly name = "SetupError";
}

/** A refusal such as a wrong token or project key does not go away by waiting. */
function asSetupError(error: unknown): unknown {
  const refused = error instanceof HttpError && error.status < 500 && error.status !== 408 && error.status !== 429;
  return refused ? new SetupError(error.message, { cause: error }) : error;
}

/** Proves the setup works before any issue is touched. It throws with the first problem found. */
export async function preflight(deps: Deps): Promise<void> {
  const { config, git, sonar, checks, log } = deps;
  const step = (name: string, message: string): void => log.write("night", "chowkidar", `preflight ${name}: ${message}`);

  const options = { cwd: config.target.path, root: config.target.allowedRoot, env: childEnv(), timeoutMs: 60_000 };
  const origin = await runCommand("git", ["remote", "get-url", "origin"], options);
  if (origin.exitCode !== 0) throw new SetupError(`target.path is not a git repo with an origin: ${outputTail(origin)}`);
  if (!origin.stdout.toLowerCase().includes(config.github.repository.toLowerCase())) {
    throw new SetupError(`target.path points at ${origin.stdout.trim()}, but github.repository is ${config.github.repository}`);
  }
  const worker = await runCommand(config.fixer.command, ["--version"], options).catch((error: unknown) => {
    throw new SetupError(`${config.fixer.command} could not be started`, { cause: error });
  });
  if (worker.exitCode !== 0) throw new SetupError(`${config.fixer.command} --version failed: ${outputTail(worker)}`);
  step("tools", `git and ${worker.stdout.trim()} are ready`);

  const mainSha = await git.fetchMain();
  const analysed = await sonar.latestMainCommit().catch((error: unknown) => {
    throw asSetupError(error);
  });
  if (analysed === null) throw new SetupError("SonarQube has no analysis of the main branch yet, so fixes could not be proven.");
  // Not a failure: a commit that SonarQube does not analyse, such as a skipped CI run, is normal.
  step("sonar", analysed === mainSha ? "main is analysed and up to date" : `the newest analysis is of ${analysed}, main is at ${mainSha}`);

  const workspace = await git.createWorkspace(mainSha, "preflight");
  try {
    await checks.setup(workspace.worktree);
    const tests = await checks.test(workspace.worktree);
    if (!tests.passed) throw new SetupError(`The tests already fail on main, so no fix could be verified: ${tests.summary}`);
    step("tests", "main passes its tests");
    // A real request, because --version works even when tirion is signed out.
    const reply = await deps.worker.run("Reply with the single word OK. Do not use any tools.", workspace.worktree);
    if (reply.status === "unavailable") throw new Error(reply.summary);
    if (reply.status !== "done") throw new SetupError(`tirion cannot do any work yet: ${reply.summary}`);
    step("worker", "tirion is signed in and answering");
  } finally {
    await git.removeWorkspace(workspace);
  }
}
