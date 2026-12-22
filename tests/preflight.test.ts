import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it, type TestContext } from "node:test";
import { preflight } from "../src/preflight.ts";
import type { Deps } from "../src/workflow/deps.ts";
import { FakeWorld, tempDir, type Scenario } from "./helpers/fake-world.ts";

function setup(t: TestContext, scenario: Partial<Scenario> = {}): { deps: Deps; world: FakeWorld } {
  const world = new FakeWorld(tempDir(t), { issues: [], ...scenario });
  const target = tempDir(t);
  execFileSync("git", ["init", "--quiet", target]);
  execFileSync("git", ["remote", "add", "origin", "https://github.com/Org/App.git"], { cwd: target });
  const deps = world.deps("preflight");
  deps.config.target.path = target;
  deps.config.github.repository = "org/app";
  // Any program that answers --version will do here.
  deps.config.fixer.command = process.execPath;
  return { deps, world };
}

describe("preflight", () => {
  it("passes when everything is ready, and changes nothing on GitHub", async (t) => {
    const { deps, world } = setup(t);
    await preflight(deps);
    assert.equal(world.effects("push").length + world.effects("pr_opened").length, 0);
  });

  it("stops when the clone and the configured repo differ", async (t) => {
    const { deps } = setup(t);
    deps.config.github.repository = "org/other";
    await assert.rejects(preflight(deps), /github\.repository is org\/other/);
  });

  it("stops when main already fails its tests", async (t) => {
    await assert.rejects(preflight(setup(t, { testsPass: false }).deps), /already fail on main/);
  });

  it("stops when tirion is signed out", async (t) => {
    const { deps } = setup(t, { worker: { status: "failed", summary: "not signed in" } });
    await assert.rejects(preflight(deps), /cannot do any work yet: not signed in/);
  });

  it("stops when SonarQube has never analysed main", async (t) => {
    const { deps } = setup(t);
    deps.sonar = { ...deps.sonar, latestMainCommit: () => Promise.resolve(null) };
    await assert.rejects(preflight(deps), /no analysis of the main branch/);
  });
});
