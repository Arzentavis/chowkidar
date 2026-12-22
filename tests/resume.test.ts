import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { loadNight, planNight, runNight } from "../src/workflow/night-run.ts";
import { FakeWorld, tempDir, testIssue, type Effect, type Scenario } from "./helpers/fake-world.ts";

const CHILD = fileURLToPath(new URL("./helpers/night-child.ts", import.meta.url));

/** Starts a night in another process, waits until it hangs after the given effect, and kills it. */
async function killDuring(t: TestContext, scenario: Scenario, effect: Effect["type"]): Promise<FakeWorld> {
  const world = new FakeWorld(tempDir(t), scenario);
  const child = spawn(process.execPath, [CHILD, world.dir, JSON.stringify(scenario)], { stdio: ["ignore", "ignore", "inherit"] });
  const exited = once(child, "exit");
  const deadline = Date.now() + 60_000;
  while (world.effects(effect).length === 0) {
    assert.ok(Date.now() < deadline && child.exitCode === null, `the child never reached ${effect}`);
    await wait(50);
  }
  child.kill("SIGKILL");
  await exited;
  world.scenario = { ...scenario, hangAt: undefined };
  return world;
}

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

  it("restarts a half-done fix in a fresh worktree", async (t) => {
    const world = await killDuring(t, { issues: [testIssue(1)], hangAt: "worker" }, "worker");
    const night = await resume(world);
    assert.equal(night.queue[0]?.result?.outcome, "merged");
    assert.equal(night.queue[0].result.branch, "chowkidar/S1128-00000001-2");
    assert.equal(world.effects("worker").length, 2);
    assert.equal(world.effects("merged").length, 1);
  });
});
