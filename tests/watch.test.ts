import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { SturdyRunStore } from "../src/night/queue.ts";
import { loadNight, planNight, runNight, type NightState } from "../src/workflow/night-run.ts";
import { FakeWorld, tempDir, testIssue } from "./helpers/fake-world.ts";

const HOUR = 3_600_000;
const START = Date.parse("2026-12-22T22:00:00Z");
const one = { runId: "one", resume: false };

function pollLines(world: FakeWorld): string[] {
  const log = readFileSync(path.join(world.dir, "one", "steps.log"), "utf8");
  return log.split("\n").filter((line) => line.includes("scout: poll ")).map((line) => line.replace(/^\S+T(\d\d:\d\d)\S+ \[night\] scout: /, "$1 "));
}

function watch(world: FakeWorld, hours: number): Promise<NightState> {
  return runNight(one, world.deps("one"), world.dir, new Date(START + hours * HOUR));
}

describe("watch mode", () => {
  it("polls every 15 minutes, logs each poll and fixes what turns up, until the time is up", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues: [testIssue(1), testIssue(2)], openAtPoll: [1, 1, 2] });
    const night = await watch(world, 1);
    assert.deepEqual(pollLines(world), [
      "22:00 poll 1: 1 open, 1 new", "22:15 poll 2: 1 open, 0 new", "22:30 poll 3: 2 open, 1 new", "22:45 poll 4: 2 open, 0 new"
    ]);
    assert.deepEqual(night.queue.map((item) => item.result?.outcome), ["merged", "merged"]);
    assert.equal(night.status, "finished");
    assert.equal(night.endedAt, "2026-12-22T23:00:00.000Z");
  });

  it("keeps the limit for the whole night", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues: [1, 2, 3].map((number) => testIssue(number)), openAtPoll: [1] });
    const deps = world.deps("one");
    deps.config.limits.maxIssuesPerNight = 2;
    const night = await runNight(one, deps, world.dir, new Date(START + HOUR));
    assert.equal(night.queue.length, 2);
  });

  it("tries again at the next poll when SonarQube was down", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues: [testIssue(1)], failingPolls: [1] });
    const night = await watch(world, 0.5);
    assert.deepEqual(pollLines(world), ["22:00 poll 1: failed: SonarQube is down", "22:15 poll 1: 1 open, 1 new"]);
    assert.equal(night.queue[0]?.result?.outcome, "merged");
    assert.equal(night.status, "finished");
  });

  it("finishes the fix it is working on when the time runs out, but starts no other", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues: [testIssue(1), testIssue(2)] });
    const deps = world.deps("one");
    const { worker } = deps;
    deps.worker = { run: async (task, worktree) => { await deps.sleep(2 * HOUR); return worker.run(task, worktree); } };
    const night = await runNight(one, deps, world.dir, new Date(START + HOUR));
    assert.deepEqual(night.queue.map((item) => item.result?.outcome), ["merged", undefined]);
    assert.equal(night.status, "finished");
    assert.match(readFileSync(path.join(world.dir, "one", "report.md"), "utf8"), /## Not finished\n\n- .*file2\.ts.*not started/);
  });

  it("keeps its end time when resumed, and still finishes an issue it had started", async (t) => {
    const world = new FakeWorld(tempDir(t), {
      issues: [testIssue(1), testIssue(2)],
      worker: { status: "unavailable", summary: "no connection" }
    });
    const stopped = await watch(world, 0.5);
    assert.equal(stopped.status, "stopped");
    assert.deepEqual(planNight(world.dir, new Date(), false), { runId: "one", resume: true });

    world.scenario = { ...world.scenario, worker: undefined };
    const night = await runNight({ runId: "one", resume: true }, world.deps("one"), world.dir, new Date(START + 9 * HOUR));
    assert.equal(night.until, "2026-12-22T22:30:00.000Z");
    assert.equal(night.status, "finished");
    assert.deepEqual(night.queue.map((item) => item.result?.outcome), ["merged", undefined]);
    assert.equal(loadNight(world.dir, "one")?.status, "finished");
  });
});

describe("the command line", () => {
  it("refuses a wrong number of hours before it does anything", () => {
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    for (const hours of ["soon", "0", "-1", "25"]) {
      const result = spawnSync(process.execPath, [cli, "run", `--hours=${hours}`], { encoding: "utf8" });
      assert.equal(result.status, 1, hours);
      assert.match(result.stderr, /--hours must be a number above 0/);
    }
  });
});

describe("the queue file on Windows", { skip: process.platform !== "win32" }, () => {
  it("waits for a program that holds the file open", async (t) => {
    const file = path.join(tempDir(t), "queue.json");
    const store = new SturdyRunStore(file);
    const run = { agent: { id: "a", name: "a", instructions: "a", model: "m" }, input: { input: "x" } };
    const { id } = await store.create(run);
    const script = [
      `$stream = [System.IO.File]::Open('${file}', 'Open', 'Read', 'Read')`,
      "Write-Output 'open'",
      "Start-Sleep -Milliseconds 1500",
      "$stream.Close()"
    ].join("\n");
    const powershell = path.join(process.env.SystemRoot ?? "", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const holder = spawn(powershell, ["-NoProfile", "-Command", script], { stdio: ["ignore", "pipe", "inherit"] });
    const exited = once(holder, "exit");
    await once(holder.stdout, "data");
    await store.update(id, { status: "running" });
    await exited;
    assert.equal((await new SturdyRunStore(file).get(id))?.status, "running");
  });
});
