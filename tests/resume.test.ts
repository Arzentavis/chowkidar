import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { loadNight, planNight, runNight } from "../src/workflow/night-run.ts";
import { testIssue, type FakeWorld } from "./helpers/fake-world.ts";
import { killDuring } from "./helpers/kill.ts";

async function resume(world: FakeWorld) {
  const runs = path.join(world.dir, "runs");
  const plan = planNight(runs, new Date(), false);
  assert.deepEqual(plan, { runId: "night", resume: true });
  return runNight({ runId: "night", resume: true }, world.deps(path.join("runs", "night")), runs);
}

describe("a killed process", () => {
  it("does not merge twice when it dies between the merge and its checkpoint", async (t) => {
    const world = await killDuring(t, { issues: [testIssue(1), testIssue(2)], hangAt: "after_merge" }, "merged");
    assert.equal(loadNight(path.join(world.dir, "runs"), "night")?.queue[0]?.result, null);

    const night = await resume(world);
    assert.deepEqual(night.queue.map((item) => item.result?.outcome), ["merged", "merged"]);
    assert.deepEqual(world.effects("merged").map((effect) => effect.number), [1, 2]);
    assert.deepEqual(world.effects("worker").map((effect) => effect.file), ["src/file1.ts", "src/file2.ts"]);
    assert.equal(world.effects("pr_opened").length, 2);
  });

  it("restarts a half-done fix in a fresh worktree, reset to the clean base commit before tirion starts", async (t) => {
    const world = await killDuring(t, { issues: [testIssue(1)], hangAt: "worker" }, "worker");
    const night = await resume(world);
    assert.equal(night.queue[0]?.result?.outcome, "merged");
    assert.equal(night.queue[0].result.branch, "chowkidar/S1128-00000001-2");
    assert.equal(world.effects("worker").length, 2);
    const fixing = world.effects().filter((effect) => effect.type === "reset" || effect.type === "worker");
    assert.deepEqual(fixing.map((effect) => effect.type), ["reset", "worker", "reset", "worker"]);
    assert.deepEqual(fixing[2], { type: "reset", worktree: "S1128-00000001-2", baseSha: "main-0" });
    assert.equal(world.effects("merged").length, 1);
  });
});
