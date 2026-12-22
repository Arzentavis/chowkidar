import { existsSync, mkdirSync } from "node:fs";
import { childEnv } from "../env.ts";
import { registerSecret } from "../redact.ts";
import { resolveInside } from "../safe-path.ts";
import type { FileTexts } from "../verifier/mechanical.ts";
import type { DiffEvidence } from "../verifier/rules.ts";
import { MAX_OUTPUT, outputTail, runCommand, type CommandResult } from "./process.ts";

export const BRANCH_PREFIX = "chowkidar/";

export interface Workspace {
  worktree: string;
  branch: string;
}

export interface GitApi {
  /** Fetches the main branch and returns its newest commit. */
  fetchMain(): Promise<string>;
  /** Makes a branch in a new worktree. It never reuses a folder, because a killed worker may still be writing to the old one. */
  createWorkspace(baseSha: string, name: string): Promise<Workspace>;
  /** Puts the worktree back to the base commit and removes new files. Ignored files, such as node_modules, stay. */
  resetWorkspace(worktree: string, baseSha: string): Promise<void>;
  diff(worktree: string, baseSha: string): Promise<DiffEvidence>;
  /** One file in full, at the base commit and as it is staged now. */
  texts(worktree: string, baseSha: string, file: string): Promise<FileTexts>;
  /** Commits everything that differs from the base as one commit, and returns it. */
  commitAll(workspace: Workspace, baseSha: string, message: string): Promise<string>;
  push(worktree: string, headSha: string, branch: string): Promise<void>;
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
  /** Undoes one commit in the worktree. Returns null when it conflicts with later work. */
  revertCommit(worktree: string, sha: string, message: string): Promise<string | null>;
  removeWorkspace(workspace: Workspace): Promise<void>;
}

export interface GitOptions {
  /** The folder that both the target repo and the worktrees must be in. */
  allowedRoot: string;
  repoPath: string;
  worktreeRoot: string;
  mainBranch: string;
  remoteUrl: string;
  githubToken: string | null;
}

const TIMEOUT_MS = 5 * 60_000;

/** Hands git the token through its environment, so it is never on a command line or in a saved git config. */
function authEnv(token: string | null): NodeJS.ProcessEnv {
  if (token === null) return {};
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  registerSecret(basic);
  return {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${basic}`
  };
}

/** Commits come from saved state and from SonarQube. Anything else, such as "--option", must not reach git's command line. */
function commit(sha: string): string {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new Error("That is not a full commit hash.");
  return sha;
}

export class GitRepo implements GitApi {
  private readonly options: GitOptions;

  constructor(options: GitOptions) {
    this.options = {
      ...options,
      repoPath: resolveInside(options.allowedRoot, options.repoPath, "The target repo"),
      worktreeRoot: resolveInside(options.allowedRoot, options.worktreeRoot, "The worktree folder")
    };
  }

  async fetchMain(): Promise<string> {
    const { mainBranch, remoteUrl, repoPath } = this.options;
    // A ref of our own, so the target repo's branches and remote-tracking refs stay as they are.
    const ref = `refs/chowkidar/${mainBranch}`;
    await this.remote(repoPath, ["fetch", "--no-tags", remoteUrl, `+refs/heads/${mainBranch}:${ref}`]);
    return this.git(repoPath, ["rev-parse", ref]);
  }

  async createWorkspace(baseSha: string, name: string): Promise<Workspace> {
    const { repoPath, allowedRoot } = this.options;
    if (!/^\w[\w-]*$/.test(name)) throw new Error("A workspace name may only hold letters, digits, _ and -.");
    const worktreeRoot = resolveInside(allowedRoot, this.options.worktreeRoot, "The worktree folder");
    mkdirSync(worktreeRoot, { recursive: true });
    for (let attempt = 1; ; attempt += 1) {
      const folder = `${name}-${attempt}`;
      const worktree = resolveInside(worktreeRoot, folder, "The worktree");
      const branch = `${BRANCH_PREFIX}${folder}`;
      const branchExists = (await this.run(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).exitCode === 0;
      if (existsSync(worktree) || branchExists) continue;
      await this.git(repoPath, ["worktree", "add", "-b", branch, worktree, commit(baseSha)]);
      return { worktree, branch };
    }
  }

  async resetWorkspace(worktree: string, baseSha: string): Promise<void> {
    await this.git(worktree, ["reset", "--hard", commit(baseSha)]);
    await this.git(worktree, ["clean", "-fd"]);
  }

  async diff(worktree: string, baseSha: string): Promise<DiffEvidence> {
    await this.git(worktree, ["add", "--all"]);
    const range = ["--cached", "--no-renames", commit(baseSha)];
    const stats = await this.git(worktree, ["diff", "--numstat", "-z", ...range]);
    const files: string[] = [];
    let linesChanged = 0;
    for (const entry of stats.split("\0").filter((item) => item !== "")) {
      const [added = "", deleted = "", ...name] = entry.split("\t");
      files.push(name.join("\t"));
      // Git prints "-" for a binary file. A lint fix never needs one, so it counts as too large.
      linesChanged += added === "-" ? Number.MAX_SAFE_INTEGER : Number(added) + Number(deleted);
    }
    const patch = await this.git(worktree, ["diff", "--unified=0", ...range]);
    const addedLines = patch
      .split(/\r?\n/)
      .filter((line) => line.startsWith("+") && !line.startsWith("+++ "))
      .map((line) => line.slice(1));
    return { files, linesChanged, addedLines };
  }

  async texts(worktree: string, baseSha: string, file: string): Promise<FileTexts> {
    const read = async (version: string): Promise<string | null> => {
      const result = await this.run(worktree, ["show", `${version}:${file}`]);
      // Output at the limit has lost its beginning, so it proves nothing.
      return result.exitCode === 0 && result.stdout.length < MAX_OUTPUT ? result.stdout : null;
    };
    return { file, before: await read(commit(baseSha)), after: await read("") };
  }

  async commitAll(workspace: Workspace, baseSha: string, message: string): Promise<string> {
    const { worktree, branch } = workspace;
    const current = await this.git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (current !== branch) throw new Error(`The worktree is on ${current}, not on ${branch}.`);
    await this.git(worktree, ["add", "--all"]);
    // Folds in anything the worker committed itself, so the branch always holds exactly one commit.
    await this.git(worktree, ["reset", "--soft", commit(baseSha)]);
    await this.git(worktree, ["commit", "-m", message]);
    return this.git(worktree, ["rev-parse", "HEAD"]);
  }

  async push(worktree: string, headSha: string, branch: string): Promise<void> {
    if (!branch.startsWith(BRANCH_PREFIX) || branch === this.options.mainBranch) {
      throw new Error(`Refusing to push to ${branch}: Chowkidar only pushes ${BRANCH_PREFIX}* branches.`);
    }
    // The target repo's pre-push hook would run changed code with the token in its environment, so it is not run here.
    // The verifier has already run the tests itself.
    await this.remote(worktree, ["-c", "core.hooksPath=/dev/null", "push", this.options.remoteUrl, `${commit(headSha)}:refs/heads/${branch}`]);
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    const result = await this.run(this.options.repoPath, ["merge-base", "--is-ancestor", commit(ancestor), commit(descendant)]);
    return result.exitCode === 0;
  }

  async revertCommit(worktree: string, sha: string, message: string): Promise<string | null> {
    const result = await this.run(worktree, ["revert", "--no-commit", commit(sha)]);
    if (result.exitCode !== 0) {
      await this.run(worktree, ["revert", "--abort"]);
      return null;
    }
    await this.git(worktree, ["commit", "-m", message]);
    return this.git(worktree, ["rev-parse", "HEAD"]);
  }

  async removeWorkspace(workspace: Workspace): Promise<void> {
    // Best effort: on Windows a folder that is still open somewhere cannot be removed, and that must not fail the run.
    const worktree = resolveInside(this.options.worktreeRoot, workspace.worktree, "The worktree");
    await this.run(this.options.repoPath, ["worktree", "remove", "--force", worktree]);
    await this.run(this.options.repoPath, ["branch", "-D", workspace.branch]);
  }

  private async run(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = {}): Promise<CommandResult> {
    const { repoPath, worktreeRoot } = this.options;
    return runCommand("git", ["-c", "core.longpaths=true", ...args], {
      cwd,
      root: cwd === repoPath ? repoPath : worktreeRoot,
      env: { ...childEnv(), GIT_TERMINAL_PROMPT: "0", ...env },
      timeoutMs: TIMEOUT_MS
    });
  }

  private async git(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = {}): Promise<string> {
    const result = await this.run(cwd, args, env);
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${outputTail(result)}`);
    return result.stdout.trim();
  }

  private remote(cwd: string, args: readonly string[]): Promise<string> {
    return this.git(cwd, args, authEnv(this.options.githubToken));
  }
}
