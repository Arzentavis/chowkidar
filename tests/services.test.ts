import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CommandChecks } from "../src/checks.ts";
import { parseConfig } from "../src/config.ts";
import { childEnv, loadSecrets } from "../src/env.ts";
import { GitHubClient } from "../src/services/github.ts";
import { JsonClient, type Fetch } from "../src/services/http.ts";
import { SonarClient } from "../src/services/sonar.ts";
import { tirionArgs, toWorkerResult } from "../src/services/tirion.ts";
import { tempDir } from "./helpers/fake-world.ts";

interface Call {
  method: string;
  url: URL;
  body: unknown;
}

/** A fetch that answers from a list, in order, and keeps what it was asked. */
function fakeFetch(...answers: [status: number, body: unknown][]): { fetch: Fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: Fetch = (input, init) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ method: init?.method ?? "GET", url: new URL(input instanceof Request ? input.url : input), body });
    const [status, answer] = answers[calls.length - 1] ?? [500, "no answer left"];
    return Promise.resolve(new Response(status === 204 ? null : JSON.stringify(answer), { status }));
  };
  return { fetch, calls };
}

describe("SonarClient", () => {
  const client = (fetch: Fetch): SonarClient =>
    new SonarClient({ baseUrl: "https://sonarcloud.io", projectKey: "org_app", token: "t", fetch });
  const apiIssue = { key: "K1", rule: "typescript:S1128", message: "m", component: "org_app:src/a.ts", line: 4, issueStatus: "FIXED" };

  it("reads every page of open issues", async () => {
    const { fetch, calls } = fakeFetch(
      [200, { paging: { total: 501 }, issues: [apiIssue] }],
      [200, { paging: { total: 501 }, issues: [{ ...apiIssue, key: "K2", line: undefined }] }]
    );
    const found = await client(fetch).openIssues(["typescript:S1128"]);
    assert.deepEqual(found.map(({ key, file, line }) => [key, file, line]), [["K1", "src/a.ts", 4], ["K2", "src/a.ts", null]]);
    assert.equal(calls[1]?.url.searchParams.get("p"), "2");
    assert.equal(calls[0]?.url.searchParams.get("issueStatuses"), "OPEN,CONFIRMED");
  });

  it("names the organisation when there is one", async () => {
    const { fetch, calls } = fakeFetch([200, { paging: { total: 0 }, issues: [] }]);
    const options = { baseUrl: "https://sonarcloud.io", organization: "org", projectKey: "org_app", token: "t", fetch };
    await new SonarClient(options).issue("K1");
    assert.equal(calls[0]?.url.searchParams.get("organization"), "org");
    assert.equal(calls[0]?.url.searchParams.get("componentKeys"), "org_app");
  });

  it("reads one issue's status, and null for an unknown issue", async () => {
    const { fetch } = fakeFetch([200, { paging: { total: 1 }, issues: [apiIssue] }], [200, { paging: { total: 0 }, issues: [] }]);
    assert.equal((await client(fetch).issue("K1"))?.status, "FIXED");
    assert.equal(await client(fetch).issue("K1"), null);
  });

  it("finds the analysed commit and gate of a pull request and of main", async () => {
    const list = { pullRequests: [{ key: "7", commit: { sha: "abc" }, status: { qualityGateStatus: "OK" } }] };
    const { fetch } = fakeFetch([200, list], [200, list], [200, { analyses: [{ revision: "def" }] }], [200, { paging: { total: 2 }, issues: [] }]);
    const sonar = client(fetch);
    assert.deepEqual(await sonar.pullRequest(7), { commit: "abc", gateStatus: "OK" });
    assert.equal(await sonar.pullRequest(8), null);
    assert.equal(await sonar.latestMainCommit(), "def");
    assert.equal(await sonar.countPullRequestIssues(7, "typescript:S1128"), 2);
  });
});

describe("GitHubClient", () => {
  const client = (fetch: Fetch): GitHubClient => new GitHubClient({ repository: "org/app", token: "t", fetch });
  const open = { number: 3, html_url: "u", state: "open", merged_at: null, merge_commit_sha: "test-merge", head: { sha: "h" } };

  it("does not mistake GitHub's test merge for a real one", async () => {
    const { fetch } = fakeFetch([200, open], [200, { ...open, state: "closed", merged_at: "now", merge_commit_sha: "real" }]);
    assert.equal((await client(fetch).pullRequest(3)).mergeSha, null);
    assert.equal((await client(fetch).pullRequest(3)).mergeSha, "real");
  });

  it("creates, finds, closes and cleans up", async () => {
    const { fetch, calls } = fakeFetch([201, open], [200, []], [201, {}], [200, {}], [204, null], [422, {}]);
    const github = client(fetch);
    assert.equal((await github.createPullRequest({ branch: "chowkidar/x", base: "main", title: "t", body: "b" })).number, 3);
    assert.equal(await github.findPullRequest("chowkidar/x"), null);
    await github.closePullRequest(3, "why");
    await github.deleteBranch("chowkidar/x");
    await github.deleteBranch("chowkidar/x");
    assert.deepEqual(calls[0]?.body, { base: "main", title: "t", body: "b", head: "chowkidar/x" });
    assert.equal(calls[1]?.url.searchParams.get("head"), "org:chowkidar/x");
    assert.deepEqual(calls[3]?.body, { state: "closed" });
  });

  it("merges only the verified commit, and reports a refused merge", async () => {
    const { fetch, calls } = fakeFetch([200, { sha: "m" }], [405, { message: "checks pending" }], [403, {}]);
    const github = client(fetch);
    assert.deepEqual(await github.merge(3, "h", "t", "m"), { status: "merged", sha: "m" });
    assert.equal((calls[0]?.body as { sha: string }).sha, "h");
    assert.equal((await github.merge(3, "h", "t", "m")).status, "blocked");
    await assert.rejects(github.merge(3, "h", "t", "m"), /403/);
  });
});

describe("JsonClient", () => {
  const options = { baseUrl: "https://example.test", headers: { authorization: "Bearer hidden" }, sleep: () => Promise.resolve() };

  it("repeats reads after temporary failures only", async () => {
    const flaky = fakeFetch([503, {}], [429, {}], [200, { ok: true }]);
    assert.deepEqual(await new JsonClient({ ...options, fetch: flaky.fetch }).get("/a"), { ok: true });
    const denied = fakeFetch([401, {}]);
    await assert.rejects(new JsonClient({ ...options, fetch: denied.fetch }).get("/a", { q: "1" }), (error: Error) => {
      assert.doesNotMatch(error.message, /hidden/);
      return error.message.includes("401");
    });
    assert.equal(denied.calls.length, 1);
  });
});

describe("settings and secrets", () => {
  it("lists every config problem at once", () => {
    assert.throws(() => parseConfig({ sonar: { baseUrl: "sonarcloud.io" }, github: { repository: "x" }, rules: { allow: ["bad"] } }, "."), (error: Error) =>
      ["target.path", "https://", "owner/name", "typescript:S1128", "limits.maxFilesChanged"].every((part) => error.message.includes(part))
    );
    assert.throws(() => parseConfig(null, "."), /JSON object/);
  });

  it("reads secrets from .env and never from the shell", (t) => {
    const file = path.join(tempDir(t), ".env");
    assert.throws(() => loadSecrets(file), /No \.env file/);
    process.env.GITHUB_TOKEN = "from-shell";
    t.after(() => delete process.env.GITHUB_TOKEN);
    writeFileSync(file, "SONAR_TOKEN=abc\n");
    assert.throws(() => loadSecrets(file), /Missing in \.env: GITHUB_TOKEN/);
    writeFileSync(file, "SONAR_TOKEN=abc\nGITHUB_TOKEN=def\n");
    assert.deepEqual(loadSecrets(file), { sonarToken: "abc", githubToken: "def" });
  });

  it("keeps tokens away from child processes", () => {
    assert.deepEqual(childEnv({ PATH: "p", SONAR_TOKEN: "a", github_token: "b", GH_TOKEN: "c" }), { PATH: "p" });
  });
});

describe("tirion", () => {
  it("runs headless and refuses anything that would need approval", () => {
    const args = tirionArgs({ model: null, effort: null, timeoutSeconds: 900, maxModelRequests: 40 });
    assert.equal(args.includes("--build-base-model") || args.includes("--reasoning-effort"), false);
    assert.equal(args[args.indexOf("--prompt") + 1], "-");
    assert.equal(args[args.indexOf("--prompt-permission-mode") + 1], "fail-on-ask");
    assert.equal(args[args.indexOf("--timeout") + 1], "900");
  });

  it("passes on the model and effort from the config, and refuses values that are neither", () => {
    const args = tirionArgs({ model: "claude-haiku-5-5", effort: "low", timeoutSeconds: 900, maxModelRequests: 40 });
    assert.equal(args[args.indexOf("--build-base-model") + 1], "claude-haiku-5-5");
    assert.equal(args[args.indexOf("--reasoning-effort") + 1], "low");
    assert.throws(() => parseConfig({ fixer: { model: "--access full", effort: "tiny" } }, "."), (error: Error) =>
      ["fixer.model must be", "fixer.effort must be"].every((part) => error.message.includes(part))
    );
  });

  it("tells a used-up plan or a failing provider apart from a fix that did not work out", () => {
    const failed = (stderr: string, exitCode = 1) => toWorkerResult({ exitCode, stdout: "", stderr, timedOut: false }, undefined);
    // The words are from tirion's own documentation.
    for (const line of [
      "quota exhausted; resets in 2h 10m (11:40 PM)",
      "Your Claude plan's limit is reached · try again once it resets",
      "Your Claude plan's extra usage limit is reached · resets in 3h",
      "Claude's service didn't take the request · try again in a moment (service at capacity)",
      "The request to the provider failed"
    ]) {
      const result = failed(`tirion: starting\n${line}\nmore`);
      assert.equal(result.status, "unavailable", line);
      assert.equal(result.summary.includes(line), true, line);
    }
    assert.equal(failed("quota exhausted; resets in 2h", 143).status, "unavailable");
    assert.equal(failed("warning: stopped early. The check `shell: npm test` still fails").status, "failed");
  });

  it("turns exit codes into results", () => {
    const result = (exitCode: number, timedOut = false) => toWorkerResult({ exitCode, stdout: "out", stderr: "err", timedOut }, undefined);
    assert.deepEqual(result(0), { status: "done", summary: "out" });
    assert.equal(result(75).status, "unavailable");
    assert.equal(result(143).status, "failed");
    assert.match(result(143).summary, /out of time/);
    assert.equal(result(1, true).status, "killed");
    assert.match(result(1, true).summary, /out of time/);
    assert.equal(result(1).status, "failed");
    assert.match(result(1).summary, /code 1: err/);
    assert.match(toWorkerResult(undefined, "ENOENT").summary, /ENOENT/);
  });
});

describe("CommandChecks", () => {
  const checks = (test: string, setup: string | null = null, timeoutMs = 20_000) => new CommandChecks({ setup, test, timeoutMs }, tmpdir());

  it("reports a pass, a failure and a timeout", async (t) => {
    const dir = tempDir(t);
    assert.equal((await checks("node -e \"process.exit(0)\"").test(dir)).passed, true);
    const failed = await checks("node -e \"console.log('boom'); process.exit(3)\"").test(dir);
    assert.equal(failed.passed, false);
    assert.match(failed.summary, /exit code 3\nboom/);
    // The second node process is a grandchild that holds the output open. The test only ends if the whole tree is stopped.
    const idle = "setInterval(() => {}, 1000)";
    const parent = `require('node:child_process').spawn(process.execPath, ['-e', '${idle}'], { stdio: 'inherit' })`;
    const slow = await checks(`node -e "${parent}"`, null, 1500).test(dir);
    assert.match(slow.summary, /out of time/);
  });

  it("throws when setup fails", async (t) => {
    const dir = tempDir(t);
    await assert.rejects(checks("unused", "node -e \"process.exit(1)\"").setup(dir), /setup command failed/);
    await checks("unused").setup(dir);
  });
});
