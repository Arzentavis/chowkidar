import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { scout } from "../src/agents/scout.ts";
import { readJson, writeJsonAtomic } from "../src/services/files.ts";
import { takeLock } from "../src/workflow/lock.ts";
import { planNight, runNight, type NightState } from "../src/workflow/night-run.ts";
import { FakeWorld, tempDir, testIssue } from "./helpers/fake-world.ts";

const issues = [1, 2, 3, 4, 5].map((number) => testIssue(number));

describe("scout", () => {
  it("queues only allow-listed, unprotected and unfinished issues, up to the limit", async (t) => {
    const world = new FakeWorld(tempDir(t), {
      issues: [
        testIssue(1),
        testIssue(2, { rule: "typescript:S9999" }),
        testIssue(3, { file: "src/a.test.ts" }),
        testIssue(4),
        testIssue(5),
        testIssue(6)
      ]
    });
    const deps = world.deps("night");
    deps.config.limits.maxIssuesPerNight = 2;
    deps.memory = { finishedKeys: () => Promise.resolve(new Set([testIssue(4).key])), remember: () => Promise.resolve() };
    assert.deepEqual((await scout(deps)).map((issue) => issue.key), [testIssue(1).key, testIssue(5).key]);
  });
});

describe("a night", () => {
  it("writes a report and remembers finished issues for the next night", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues: issues.slice(0, 2) });
    const night = await runNight({ runId: "one", resume: false }, world.deps("one"), world.dir);
    assert.equal(night.status, "finished");
    assert.match(readFileSync(path.join(world.dir, "one", "report.md"), "utf8"), /\| 2 \| 2 \| 0 \|/);
    const next = await runNight({ runId: "two", resume: false }, world.deps("two"), world.dir);
    assert.equal(next.queue.length, 0);
    assert.equal(world.effects("worker").length, 2);
  });

  it("stops after three rejections in a row and leaves the rest for another night", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues, fixGate: "ERROR" });
    const night = await runNight({ runId: "one", resume: false }, world.deps("one"), world.dir);
    assert.equal(night.status, "finished");
    assert.match(night.stopReason ?? "", /3 fixes in a row/);
    assert.equal(world.effects("worker").length, 3);
    // The rejected ones are finished for good, so only the two that were not tried are left.
    assert.equal(night.eligibleOpen, 2);
    assert.match(readFileSync(path.join(world.dir, "one", "report.md"), "utf8"), /Eligible issues still open: 2\n/);
  });

  it("ends normally when SonarQube cannot say what is still open", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues: issues.slice(0, 1), failingPolls: [2] });
    const night = await runNight({ runId: "one", resume: false }, world.deps("one"), world.dir);
    assert.equal(night.status, "finished");
    assert.equal(night.eligibleOpen, null);
    assert.match(readFileSync(path.join(world.dir, "one", "report.md"), "utf8"), /still open: unknown, because SonarQube/);
  });

  it("stops at once when a revert needs a person", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues, statusAfterMerge: "OPEN", revertGate: "ERROR" });
    const night = await runNight({ runId: "one", resume: false }, world.deps("one"), world.dir);
    assert.match(night.stopReason ?? "", /unproven fix/);
    assert.equal(world.effects("worker").length, 1);
  });

  it("stays unfinished after an outside failure, and still writes a report", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues, worker: { status: "unavailable", summary: "no connection" } });
    const night = await runNight({ runId: "one", resume: false }, world.deps("one"), world.dir);
    assert.equal(night.status, "stopped");
    assert.match(readFileSync(path.join(world.dir, "one", "report.md"), "utf8"), /Not finished/);
    assert.deepEqual(planNight(world.dir, new Date(), false), { runId: "one", resume: true });
  });
});

describe("planNight", () => {
  const today = new Date(2026, 11, 22, 23, 0);
  const save = (dir: string, runId: string, status: NightState["status"]): void =>
    writeJsonAtomic(path.join(dir, runId, "night.json"), { runId, status, queue: [] });

  it("runs once per date unless asked again", (t) => {
    const dir = tempDir(t);
    assert.deepEqual(planNight(path.join(dir, "missing"), today, false), { runId: "2026-12-22", resume: false });
    save(dir, "2026-12-22", "finished");
    assert.equal(planNight(dir, today, false), null);
    assert.deepEqual(planNight(dir, today, true), { runId: "2026-12-22-2", resume: false });
  });

  it("puts an unfinished night first", (t) => {
    const dir = tempDir(t);
    save(dir, "2026-12-20", "running");
    save(dir, "2026-12-21", "finished");
    assert.deepEqual(planNight(dir, today, true), { runId: "2026-12-20", resume: true });
  });
});

describe("files and the lock", () => {
  it("replaces a file in one step and refuses a damaged one", (t) => {
    const file = path.join(tempDir(t), "a", "state.json");
    assert.equal(readJson(file), undefined);
    writeJsonAtomic(file, { n: 1 });
    writeJsonAtomic(file, { n: 2 });
    assert.deepEqual(readJson(file), { n: 2 });
    assert.equal(existsSync(`${file}.tmp`), false);
    writeFileSync(file, "{");
    assert.throws(() => readJson(file), SyntaxError);
  });

  it("lets one process in, and takes over from a dead one", (t) => {
    const dir = tempDir(t);
    const release = takeLock(dir);
    assert.throws(() => takeLock(dir), /already running/);
    release();
    writeFileSync(path.join(dir, "chowkidar.lock"), "999999999");
    takeLock(dir)();
  });
});
