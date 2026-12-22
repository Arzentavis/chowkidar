import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { SetupError } from "../src/preflight.ts";
import { toWorkerResult } from "../src/services/tirion.ts";
import type { Deps } from "../src/workflow/deps.ts";
import { runNight, type NightState } from "../src/workflow/night-run.ts";
import { runSession } from "../src/workflow/session.ts";
import { FakeWorld, tempDir, testIssue } from "./helpers/fake-world.ts";

/*
 * `run --hours 6.5` through long outages. The clock is fake, so hours pass in no time, but the night, the queue and
 * the checkpoints are the real ones.
 */

const HOUR = 3_600_000;
const START = Date.parse("2026-12-22T22:00:00Z");
const END = new Date(START + 6.5 * HOUR);

/** The same service, but every call fails while `isDown` says so. */
function unreliable<T extends object>(service: T, isDown: () => boolean, message: string): T {
  return new Proxy(service, {
    get: (target, name) => {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== "function") return member;
      return (...args: unknown[]): unknown => (isDown() ? Promise.reject(new Error(message)) : Reflect.apply(member, target, args));
    }
  });
}

function stepsLog(world: FakeWorld): string {
  return readFileSync(path.join(world.dir, "one", "steps.log"), "utf8");
}

function newWorld(t: TestContext): { world: FakeWorld; deps: Deps } {
  const world = new FakeWorld(tempDir(t), { issues: [testIssue(1), testIssue(2)] });
  return { world, deps: world.deps("one") };
}

/** Both issues got merged once each, after the outage, and the night lasted until its end time. */
function assertRecovered(world: FakeWorld, night: NightState, problem: RegExp): void {
  assert.equal(night.status, "finished");
  assert.equal(night.stopReason, null);
  assert.equal(night.endedAt, END.toISOString());
  assert.deepEqual(night.queue.map((item) => item.result?.outcome), ["merged", "merged"]);
  assert.equal(world.effects("pr_opened").length, 2);
  assert.equal(world.effects("merged").length, 2);
  const waits = stepsLog(world).split("\n").filter((line) => line.includes("chowkidar: waiting until "));
  assert.ok(waits.length >= 20, `only ${waits.length} waits were logged`);
  for (const line of waits) assert.match(line, problem);
}

describe("an outage of more than five hours in watch mode", () => {
  // Longer than the five hours after which a Claude plan's limit resets.
  const downUntil = START + 5.25 * HOUR;

  it("tirion's usage limit: waits, tries again, and leaves no worktree behind for each attempt", async (t) => {
    const { world, deps } = newWorld(t);
    const { worker } = deps;
    const limit = { exitCode: 1, stdout: "", stderr: "Your Claude plan's limit is reached · try again once it resets", timedOut: false };
    deps.worker = {
      run: (task, worktree) => (deps.now().getTime() < downUntil ? Promise.resolve(toWorkerResult(limit, undefined)) : worker.run(task, worktree))
    };
    assertRecovered(world, await runNight({ runId: "one", resume: false }, deps, world.dir, END), /plan's limit is reached/);
    assert.ok(world.effects("workspace").length > 20);
    assert.equal(world.effects("workspace_removed").length, world.effects("workspace").length);
  });

  const cases: { name: string; services: ("sonar" | "github" | "git")[]; afterFirstFix: boolean }[] = [
    { name: "SonarQube, from the start", services: ["sonar"], afterFirstFix: false },
    { name: "SonarQube, in the middle of a fix", services: ["sonar"], afterFirstFix: true },
    { name: "GitHub, in the middle of a fix", services: ["github"], afterFirstFix: true },
    { name: "the whole network, from the start", services: ["sonar", "github", "git"], afterFirstFix: false },
    { name: "the whole network, in the middle of a fix", services: ["sonar", "github", "git"], afterFirstFix: true }
  ];
  for (const { name, services, afterFirstFix } of cases) {
    it(`${name}: waits, tries again, and merges nothing twice`, async (t) => {
      const { world, deps } = newWorld(t);
      const isDown = (): boolean => deps.now().getTime() < downUntil && (!afterFirstFix || world.effects("worker").length > 0);
      const broken = { ...deps };
      if (services.includes("sonar")) broken.sonar = unreliable(deps.sonar, isDown, "fetch failed");
      if (services.includes("github")) broken.github = unreliable(deps.github, isDown, "fetch failed");
      if (services.includes("git")) broken.git = unreliable(deps.git, isDown, "fetch failed");
      assertRecovered(world, await runNight({ runId: "one", resume: false }, broken, world.dir, END), /fetch failed/);
      assert.equal(world.effects("worker").length, 2);
    });
  }

  it("SonarQube answers but analyses nothing: rejections for that reason alone do not end the night", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues: [1, 2, 3, 4, 5].map((number) => testIssue(number)), fixGate: null });
    const night = await runNight({ runId: "one", resume: false }, world.deps("one"), world.dir, END);
    assert.deepEqual(night.queue.map((item) => item.result?.outcome), Array(5).fill("rejected"));
    assert.equal(night.stopReason, null);
    assert.equal(night.endedAt, END.toISOString());
  });
});

describe("the whole command", () => {
  /** Runs the command with a preflight that fails until the given time. */
  function start(t: TestContext, options: { failUntil: number; error: Error; until: Date | null }) {
    const { world, deps } = newWorld(t);
    let attempts = 0;
    const exitCode = runSession({
      runsDir: world.dir,
      again: false,
      until: options.until,
      now: () => new Date(START),
      // The folder of the log is always "one", whatever the night is called.
      createDeps: () => deps,
      preflight: () => {
        attempts += 1;
        return deps.now().getTime() < options.failUntil ? Promise.reject(options.error) : Promise.resolve();
      }
    });
    return { world, deps, exitCode, attempts: () => attempts };
  }

  it("waits out an outage during preflight, then works as usual", async (t) => {
    const run = start(t, { failUntil: START + HOUR, error: new Error("fetch failed"), until: END });
    assert.equal(await run.exitCode, 0);
    assert.equal(run.attempts(), 5);
    assert.equal(run.world.effects("merged").length, 2);
    assert.match(stepsLog(run.world), /chowkidar: trying again at 2026-12-22T22:15:00\.000Z because of: fetch failed/);
  });

  it("keeps trying until the time is up, and only then gives up", async (t) => {
    const run = start(t, { failUntil: Infinity, error: new Error("fetch failed"), until: END });
    assert.equal(await run.exitCode, 1);
    assert.equal(run.deps.now().toISOString(), END.toISOString());
    assert.equal(run.attempts(), 26);
  });

  it("stops at once for a wrong setup, and without --hours for any trouble", async (t) => {
    const wrong = start(t, { failUntil: Infinity, error: new SetupError("wrong token"), until: END });
    await assert.rejects(wrong.exitCode, /wrong token/);
    const once = start(t, { failUntil: Infinity, error: new Error("fetch failed"), until: null });
    await assert.rejects(once.exitCode, /fetch failed/);
    assert.deepEqual([wrong.attempts(), once.attempts()], [1, 1]);
  });
});
