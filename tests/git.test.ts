import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { GitRepo } from "../src/services/git.ts";
import { tempDir } from "./helpers/fake-world.ts";

/** A real repo with a bare "remote" beside it. */
function setup(t: TestContext) {
  const dir = tempDir(t);
  const repoPath = path.join(dir, "repo");
  const remoteUrl = path.join(dir, "remote.git");
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: repoPath, encoding: "utf8", stdio: "pipe" }).trim();
  execFileSync("git", ["init", "--quiet", "--bare", remoteUrl]);
  execFileSync("git", ["init", "--quiet", "-b", "main", repoPath]);
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.test");
  git("config", "core.autocrlf", "false");
  writeFileSync(path.join(repoPath, "a.ts"), "one\ntwo\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  git("push", "--quiet", remoteUrl, "main");
  const repo = new GitRepo({ allowedRoot: dir, repoPath, worktreeRoot: path.join(dir, "trees"), mainBranch: "main", remoteUrl, githubToken: null });
  return { git, repo };
}

describe("GitRepo", () => {
  it("commits, pushes and reverts a fix without touching the target's own checkout", async (t) => {
    const { git, repo } = setup(t);
    const base = await repo.fetchMain();
    const workspace = await repo.createWorkspace(base, "fix");
    assert.equal(workspace.branch, "chowkidar/fix-1");
    const file = path.join(workspace.worktree, "a.ts");
    writeFileSync(file, "one\n2 // NOSONAR\n");
    writeFileSync(path.join(workspace.worktree, "new.ts"), "x\n");

    const diff = await repo.diff(workspace.worktree, base);
    assert.deepEqual(diff, { files: ["a.ts", "new.ts"], linesChanged: 3, addedLines: ["2 // NOSONAR", "x"] });

    assert.deepEqual(await repo.texts(workspace.worktree, base, "a.ts"), { file: "a.ts", before: "one\ntwo\n", after: "one\n2 // NOSONAR\n" });
    assert.deepEqual(await repo.texts(workspace.worktree, base, "new.ts"), { file: "new.ts", before: null, after: "x\n" });

    const head = await repo.commitAll(workspace, base, "fix");
    await repo.push(workspace.worktree, head, workspace.branch);
    assert.match(git("ls-remote", "../remote.git", "refs/heads/chowkidar/fix-1"), new RegExp(`^${head}`));
    assert.equal(await repo.isAncestor(base, head), true);
    assert.equal(await repo.isAncestor(head, base), false);

    assert.notEqual(await repo.revertCommit(workspace.worktree, head, "revert"), null);
    assert.equal(readFileSync(file, "utf8"), "one\ntwo\n");
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(git("rev-parse", "HEAD"), base);
  });

  it("folds the worker's own commits into one", async (t) => {
    const { git, repo } = setup(t);
    const base = await repo.fetchMain();
    const workspace = await repo.createWorkspace(base, "fix");
    writeFileSync(path.join(workspace.worktree, "a.ts"), "changed\n");
    execFileSync("git", ["commit", "--quiet", "-am", "by the worker"], { cwd: workspace.worktree });
    const head = await repo.commitAll(workspace, base, "by chowkidar");
    assert.equal(git("log", "--format=%s", `${base}..${head}`), "by chowkidar");
  });

  it("resets a half-done worktree to the clean base commit and keeps ignored files", async (t) => {
    const { repo } = setup(t);
    const base = await repo.fetchMain();
    const { worktree } = await repo.createWorkspace(base, "fix");
    const inTree = (...args: string[]): string => execFileSync("git", args, { cwd: worktree, encoding: "utf8" }).trim();
    const exclude = inTree("rev-parse", "--path-format=absolute", "--git-path", "info/exclude");
    writeFileSync(exclude, "node_modules/\n");
    mkdirSync(path.join(worktree, "node_modules"));
    writeFileSync(path.join(worktree, "node_modules", "kept.js"), "");
    writeFileSync(path.join(worktree, "a.ts"), "committed by a killed worker\n");
    inTree("commit", "--quiet", "-am", "half done");
    writeFileSync(path.join(worktree, "a.ts"), "half an edit\n");
    writeFileSync(path.join(worktree, "staged.ts"), "x\n");
    inTree("add", "staged.ts");
    mkdirSync(path.join(worktree, "new"));
    writeFileSync(path.join(worktree, "new", "file.ts"), "x\n");

    await repo.resetWorkspace(worktree, base);
    assert.equal(inTree("rev-parse", "HEAD"), base);
    assert.equal(inTree("status", "--porcelain"), "");
    assert.equal(readFileSync(path.join(worktree, "a.ts"), "utf8"), "one\ntwo\n");
    assert.equal(existsSync(path.join(worktree, "node_modules", "kept.js")), true);
    assert.deepEqual((await repo.diff(worktree, base)).files, []);
  });

  it("never reuses a worktree, and removes one cleanly", async (t) => {
    const { git, repo } = setup(t);
    const base = await repo.fetchMain();
    const first = await repo.createWorkspace(base, "fix");
    const second = await repo.createWorkspace(base, "fix");
    assert.equal(second.branch, "chowkidar/fix-2");
    await repo.removeWorkspace(first);
    assert.equal(existsSync(first.worktree), false);
    assert.equal(git("branch", "--list", first.branch), "");
  });

  it("refuses to push to main or any branch that is not its own", async (t) => {
    const { git, repo } = setup(t);
    const base = await repo.fetchMain();
    for (const branch of ["main", "feature/x", "refs/heads/main"]) {
      await assert.rejects(repo.push(".", base, branch), /Refusing to push/);
    }
    assert.match(git("ls-remote", "../remote.git", "refs/heads/main"), new RegExp(`^${base}`));
  });

  it("returns null for a revert that conflicts", async (t) => {
    const { repo } = setup(t);
    const base = await repo.fetchMain();
    const workspace = await repo.createWorkspace(base, "fix");
    const file = path.join(workspace.worktree, "a.ts");
    writeFileSync(file, "one\nfixed\n");
    const fix = await repo.commitAll(workspace, base, "fix");
    writeFileSync(file, "one\nsomething else\n");
    await repo.commitAll(workspace, fix, "later work");
    assert.equal(await repo.revertCommit(workspace.worktree, fix, "revert"), null);
  });
});
