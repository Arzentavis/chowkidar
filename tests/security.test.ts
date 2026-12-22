import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig, parseConfig } from "../src/config.ts";
import { cleanText, logLine } from "../src/log-text.ts";
import { StepLog } from "../src/report/step-log.ts";
import { reportSummary } from "../src/report/summary.ts";
import { splitCommand, toProcess } from "../src/services/command-line.ts";
import { writeJsonAtomic } from "../src/services/files.ts";
import { GitRepo } from "../src/services/git.ts";
import { JsonClient } from "../src/services/http.ts";
import { runCommand } from "../src/services/process.ts";
import { tempDir } from "./helpers/fake-world.ts";

// One block for each finding that SonarQube Cloud reported on the first commit.

const ESCAPE = String.fromCodePoint(27);
const FORGED = `real\r\n2026-12-22T00:00:00.000Z [night] verifier: forged${ESCAPE}[2J`;

/** Chowkidar's folder with a neighbour outside of it, and a link that leads from one to the other. */
function folders(t: TestContext): { root: string; home: string; outside: string } {
  const root = tempDir(t);
  const home = path.join(root, "workspace", "chowkidar");
  const outside = path.join(root, "outside");
  mkdirSync(home, { recursive: true });
  mkdirSync(outside);
  // A junction needs no special rights on Windows. Other systems ignore the type.
  symlinkSync(outside, path.join(root, "workspace", "link"), "junction");
  return { root, home, outside };
}

const night = (stopReason: string | null) => ({
  runId: "n", startedAt: "s", endedAt: "e", status: "finished", stopReason, queue: []
});

describe("cli.ts: the report command", () => {
  it("cannot be sent outside runs/ (path traversal)", (t) => {
    const { home, outside } = folders(t);
    const runs = path.join(home, "runs");
    writeJsonAtomic(path.join(runs, "2026-12-22", "night.json"), night(null));
    writeJsonAtomic(path.join(outside, "night.json"), night(null));
    assert.match(reportSummary(runs, "2026-12-22"), /0 tried, 0 merged, 0 rejected/);
    for (const request of ["../../../outside", outside, "..", ".", "", "2026-12-22/../../../../outside"]) {
      assert.throws(() => reportSummary(runs, request), /no run with that name/, request);
    }
  });

  it("prints counts and a location, but no text from the report (data disclosure)", (t) => {
    const { home } = folders(t);
    const secret = "an-unusual-secret-that-no-pattern-knows";
    writeJsonAtomic(path.join(home, "2026-12-22", "night.json"), night(secret));
    writeFileSync(path.join(home, "2026-12-22", "report.md"), `Tests failed: ${secret}`);
    const shown = reportSummary(home, undefined);
    assert.match(shown, /report\.md$/);
    assert.equal(shown.includes(secret), false);
  });
});

describe("cli.ts: log injection", () => {
  it("turns text from outside into one plain line", () => {
    assert.equal(logLine(FORGED), "real | 2026-12-22T00:00:00.000Z [night] verifier: forged[2J");
    for (const code of [0, 7, 8, 11, 27, 127, 0x85, 0x9b, 0x200b, 0x202e, 0x2028, 0x2029, 0xfeff]) {
      assert.doesNotMatch(logLine(`a${String.fromCodePoint(code)}b`), /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, String(code));
    }
    assert.equal(cleanText("a\r\nb\tc"), "a\nb c");
  });

  it("still masks a token that is broken up by an invisible character", () => {
    const token = ["ghp", "a1B2".repeat(9)].join("_");
    assert.equal(logLine(`x ${token.slice(0, 9)}${ESCAPE}${token.slice(9)} y`), "x [redacted] y");
  });

  it("cleans a server's answer, the step log and the last error on the console", async (t) => {
    const lines: string[] = [];
    new StepLog(tempDir(t), () => new Date(0), (line) => lines.push(line)).write(FORGED, "scout", FORGED);
    assert.equal(lines.length, 1);
    assert.doesNotMatch(lines[0] ?? "", /\p{Cc}/u);

    const fetch = () => Promise.resolve(new Response(FORGED, { status: 400 }));
    await assert.rejects(new JsonClient({ baseUrl: "https://example.test", headers: {}, fetch }).get("/a"), (error: Error) => {
      assert.doesNotMatch(error.message, /\p{Cc}/u);
      return error.message.includes("400");
    });

    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const result = spawnSync(process.execPath, [cli, `--unknown${FORGED}`], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr.trimEnd(), /\p{Cc}/u);
  });
});

describe("config.ts: path traversal", () => {
  it("loads a config file only from Chowkidar's own folder", (t) => {
    const { home, outside } = folders(t);
    for (const folder of [home, outside]) writeFileSync(path.join(folder, "c.json"), "{}");
    // Found and read: the complaint is about its contents.
    assert.throws(() => loadConfig("c.json", home), /Config problems/);
    assert.throws(() => loadConfig(path.join(home, "c.json"), home), /Config problems/);
    for (const name of ["../../outside/c.json", path.join(outside, "c.json"), "../link/c.json", "..", "c.json\0.txt"]) {
      assert.throws(() => loadConfig(name, home), /must be inside|control characters/, name);
    }
    assert.throws(() => loadConfig("missing.json", home), /directly in/);
  });

  it("keeps the target and the worktrees beside Chowkidar", (t) => {
    const { root, home, outside } = folders(t);
    const problems = (target: object): string => {
      try {
        parseConfig({ target }, home);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    assert.doesNotMatch(problems({ path: "../express", mainBranch: "master" }), /target\./);
    for (const bad of ["../../outside", outside, "../link/express", "..", root]) {
      assert.match(problems({ path: bad, mainBranch: "master" }), /target\.path: It must be inside/, bad);
      assert.match(problems({ path: "../express", mainBranch: "master", worktreeRoot: bad }), /target\.worktreeRoot: It must be/, bad);
    }
    for (const mainBranch of ["--upload-pack=x", "a..b", "a b"]) assert.match(problems({ path: "../x", mainBranch }), /plain branch name/);
  });
});

describe("git.ts: path traversal", () => {
  const options = { mainBranch: "main", remoteUrl: "unused", githubToken: null };
  const sha = "a".repeat(40);

  it("refuses folders outside the allowed root, also behind a link", (t) => {
    const { root, outside } = folders(t);
    const allowedRoot = path.join(root, "workspace");
    const repoPath = path.join(allowedRoot, "express");
    for (const worktreeRoot of [outside, path.join(allowedRoot, "..", "outside"), path.join(allowedRoot, "link", "trees"), allowedRoot]) {
      assert.throws(() => new GitRepo({ ...options, allowedRoot, repoPath, worktreeRoot }), /worktree folder must be inside/);
    }
    assert.throws(() => new GitRepo({ ...options, allowedRoot, repoPath: outside, worktreeRoot: repoPath }), /target repo must be inside/);
    assert.equal(existsSync(path.join(outside, "trees")), false);
  });

  it("refuses workspaces and saved worktrees that lead elsewhere", async (t) => {
    const { root, outside } = folders(t);
    const allowedRoot = path.join(root, "workspace");
    const repo = new GitRepo({
      ...options, allowedRoot, repoPath: path.join(allowedRoot, "express"), worktreeRoot: path.join(allowedRoot, "trees")
    });
    for (const name of ["../x", "a/b", "-x", ""]) await assert.rejects(repo.createWorkspace(sha, name), /workspace name/);
    await assert.rejects(repo.diff(outside, sha), /working folder must be inside/);
    await assert.rejects(repo.removeWorkspace({ worktree: outside, branch: "b" }), /worktree must be inside/);
  });
});

describe("process.ts: command arguments", () => {
  it("passes arguments on untouched, with no shell to interpret them", async (t) => {
    const root = tempDir(t);
    const args = ["a & echo injected", "$(whoami)", "%PATH%", '"', "| more", "; exit 9"];
    const script = "console.log(JSON.stringify(process.argv.slice(1)))";
    const result = await runCommand(process.execPath, ["-e", script, "--", ...args], { cwd: root, root, env: {}, timeoutMs: 20_000 });
    assert.deepEqual(JSON.parse(result.stdout), args);
  });

  it("splits the config's command lines itself and refuses shell operators", () => {
    assert.deepEqual(splitCommand("npm run test -- --grep \"two words\" 'x y'"), ["npm", "run", "test", "--", "--grep", "two words", "x y"]);
    assert.deepEqual(splitCommand('node -e "a && b"'), ["node", "-e", "a && b"]);
    for (const line of ["npm test && del x", "npm test | more", "npm test > out", "npm test; ls", "npm test & calc", 'npm "test', " "]) {
      assert.throws(() => splitCommand(line), Error, line);
    }
    const npm = toProcess("npm test");
    assert.equal(npm.command, process.execPath);
    assert.match(npm.args[0] ?? "", /npm-cli\.js$/);
    assert.deepEqual(npm.args.slice(1), ["test"]);
  });

  it("does not let a commit from outside become a git option", async (t) => {
    const allowedRoot = tempDir(t);
    const repo = new GitRepo({
      allowedRoot, repoPath: path.join(allowedRoot, "r"), worktreeRoot: path.join(allowedRoot, "t"),
      mainBranch: "main", remoteUrl: "unused", githubToken: null
    });
    for (const bad of ["--output=x", "HEAD", "abc123", `${"a".repeat(40)} --x`]) {
      await assert.rejects(repo.isAncestor("a".repeat(40), bad), /not a full commit hash/, bad);
    }
  });
});

describe("process.ts: path traversal", () => {
  it("starts nothing in a folder outside its root", async (t) => {
    const { root, outside } = folders(t);
    const allowed = path.join(root, "workspace");
    for (const cwd of [outside, path.join(allowed, ".."), path.join(allowed, "link"), `${allowed}-other`]) {
      const run = runCommand(process.execPath, ["--version"], { cwd, root: allowed, env: {}, timeoutMs: 20_000 });
      await assert.rejects(run, /working folder must be inside/, cwd);
    }
  });
});
