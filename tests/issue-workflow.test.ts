import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fixerTask } from "../src/agents/fixer.ts";
import { newIssueState, type IssueState } from "../src/types.ts";
import { runIssue } from "../src/workflow/issue-workflow.ts";
import { FakeWorld, tempDir, testConfig, testIssue, type Scenario } from "./helpers/fake-world.ts";

async function play(t: TestContext, scenario: Partial<Scenario>): Promise<{ world: FakeWorld; state: IssueState }> {
  const issue = testIssue(1);
  const world = new FakeWorld(tempDir(t), { issues: [issue], ...scenario });
  const state = await runIssue(newIssueState("night", issue), world.deps("night"), path.join(world.dir, "night"));
  return { world, state };
}

const count = (world: FakeWorld) => ({
  opened: world.effects("pr_opened").length,
  merged: world.effects("merged").length,
  closed: world.effects("pr_closed").length
});

describe("one issue, start to finish", () => {
  it("merges a good fix through one pull request", async (t) => {
    const { world, state } = await play(t, {});
    assert.equal(state.outcome, "merged");
    assert.equal(state.issueStatusOnMain, "FIXED");
    assert.deepEqual(count(world), { opened: 1, merged: 1, closed: 0 });
    assert.match(String(world.effects("merged")[0]?.message), /Chowkidar-Issue: AZISSUE-00000001/);
  });

  it("logs a timestamped line for every step", async (t) => {
    const { world } = await play(t, {});
    const lines = readFileSync(path.join(world.dir, "night", "steps.log"), "utf8").trim().split("\n");
    assert.equal(lines.every((line) => /^\d{4}-\d\d-\d\dT[\d:.]+Z \[AZISSUE-00000001\] \w+: /.test(line)), true);
    for (const step of ["fixer_fix", "verifier_tests", "verifier_merge", "verifier_confirm", "verifier_finish"]) {
      assert.equal(lines.some((line) => line.includes(`${step}: started`)), true, step);
    }
  });

  it("opens no pull request when the tests fail", async (t) => {
    const { world, state } = await play(t, { testsPass: false });
    assert.equal(state.outcome, "rejected");
    assert.deepEqual(count(world), { opened: 0, merged: 0, closed: 0 });
  });

  it("opens no pull request when the change hides the issue", async (t) => {
    const diff = { files: ["src/file1.ts"], linesChanged: 1, addedLines: ["x(); // NOSONAR"] };
    const { world, state } = await play(t, { diff });
    assert.equal(state.rejection?.step, "fixer_commit");
    assert.equal(world.effects("push").length, 0);
  });

  it("closes the pull request without merging when the gate is red", async (t) => {
    const { world, state } = await play(t, { fixGate: "ERROR" });
    assert.equal(state.outcome, "rejected");
    assert.deepEqual(count(world), { opened: 1, merged: 0, closed: 1 });
  });

  it("gives up on a gate that never arrives", async (t) => {
    const { world, state } = await play(t, { fixGate: null });
    assert.match(state.rejection?.reasons[0]?.text ?? "", /in time/);
    assert.equal(count(world).merged, 0);
  });

  it("does not merge when main moved during the checks", async (t) => {
    const { world, state } = await play(t, { mainMoves: true });
    assert.match(state.rejection?.reasons[0]?.text ?? "", /Main moved/);
    assert.equal(count(world).merged, 0);
  });

  it("skips an issue that is already fixed", async (t) => {
    const { world, state } = await play(t, { statusBefore: "FIXED" });
    assert.equal(state.outcome, "skipped");
    assert.equal(world.effects("worker").length, 0);
  });

  it("rejects when tirion fails and leaves no change", async (t) => {
    const diff = { files: [], linesChanged: 0, addedLines: [] };
    const { world, state } = await play(t, { worker: { status: "failed", summary: "tirion ran out of time" }, diff });
    assert.equal(state.rejection?.step, "fixer_fix");
    assert.equal(state.rejection.reasons[0]?.retryable, true);
    assert.equal(world.effects("push").length, 0);
  });

  it("hands the change to the Verifier when tirion exits with an error but left one", async (t) => {
    const worker = { status: "failed", summary: "tirion exited with code 1: the check `npm test` still fails" } as const;
    const good = await play(t, { worker });
    assert.equal(good.state.outcome, "merged");
    assert.equal(good.world.effects("tests").length, 1);
    assert.match(readFileSync(path.join(good.world.dir, "night", "steps.log"), "utf8"), /left a change, so the Verifier decides/);

    const failing = await play(t, { worker, testsPass: false });
    assert.equal(failing.state.rejection?.step, "verifier_tests");
    const outOfScope = await play(t, { worker, diff: { files: ["src/file1.ts", "package.json"], linesChanged: 2, addedLines: [] } });
    assert.equal(outOfScope.state.rejection?.step, "fixer_commit");
  });

  it("does not trust a change when tirion had to be killed", async (t) => {
    const { world, state } = await play(t, { worker: { status: "killed", summary: "tirion had to be stopped" } });
    assert.equal(state.rejection?.step, "fixer_fix");
    assert.equal(world.effects("push").length, 0);
  });

  it("tells tirion to make the edit only, because testing is the Verifier's job", () => {
    assert.match(fixerTask(testIssue(1), testConfig().limits), /Do not run tests, lint, builds or any other command/);
  });
});

describe("when the issue is still open after the merge", () => {
  it("reverts through a second pull request and never pushes to main", async (t) => {
    const { world, state } = await play(t, { statusAfterMerge: "OPEN" });
    assert.equal(state.outcome, "rejected");
    assert.equal(state.revert?.status, "merged");
    assert.deepEqual(count(world), { opened: 2, merged: 2, closed: 0 });
    assert.equal(world.effects("push").every((effect) => String(effect.branch).startsWith("chowkidar/")), true);
  });

  it("leaves the revert open for a person when its gate is red", async (t) => {
    const { world, state } = await play(t, { statusAfterMerge: "OPEN", revertGate: "ERROR" });
    assert.equal(state.revert?.status, "needs_human");
    assert.deepEqual(count(world), { opened: 2, merged: 1, closed: 0 });
  });

  it("asks for a person when the revert conflicts", async (t) => {
    const { state } = await play(t, { statusAfterMerge: "OPEN", revertConflicts: true });
    assert.equal(state.revert?.status, "needs_human");
    assert.match(state.revert?.note ?? "", /conflicts/);
  });
});

describe("when something outside fails", () => {
  it("stops, then carries on from the failed step without repeating earlier ones", async (t) => {
    const issue = testIssue(1);
    const world = new FakeWorld(tempDir(t), { issues: [issue] });
    const runDir = path.join(world.dir, "night");
    const deps = world.deps("night");
    const broken = { ...deps, checks: { ...deps.checks, test: () => Promise.reject(new Error("disk full")) } };
    await assert.rejects(runIssue(newIssueState("night", issue), broken, runDir), /verifier_tests: .*disk full/);
    assert.equal(world.effects("worker").length, 1);

    const state = await runIssue(newIssueState("night", issue), deps, runDir);
    assert.equal(state.outcome, "merged");
    assert.equal(world.effects("worker").length, 1);
  });

  it("tries again when tirion cannot reach its provider", async (t) => {
    await assert.rejects(play(t, { worker: { status: "unavailable", summary: "no connection" } }), /no connection/);
  });
});
