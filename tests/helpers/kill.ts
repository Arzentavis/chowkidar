import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { FakeWorld, tempDir, type Effect, type Scenario } from "./fake-world.ts";

const CHILD = fileURLToPath(new URL("./night-child.ts", import.meta.url));

/** Starts a night in another process, waits until it hangs after the given effect, and kills it. */
export async function killDuring(t: TestContext, scenario: Scenario, effect: Effect["type"]): Promise<FakeWorld> {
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
