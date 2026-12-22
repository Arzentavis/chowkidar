import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import type { NightContext } from "../src/night/context.ts";
import { NightBook } from "../src/night/state.ts";
import { createAgents } from "../src/team/agents.ts";
import { chowkidarTeam } from "../src/team/team.ts";
import { runNight, type NightState } from "../src/workflow/night-run.ts";
import { FakeWorld, tempDir, testIssue, type Effect, type Scenario } from "./helpers/fake-world.ts";
import { killDuring } from "./helpers/kill.ts";

function logLines(world: FakeWorld): string[] {
  return readFileSync(path.join(world.dir, "runs", "night", "steps.log"), "utf8").trim().split("\n");
}

function run(world: FakeWorld, resume = false): Promise<NightState> {
  return runNight({ runId: "night", resume }, world.deps(path.join("runs", "night")), path.join(world.dir, "runs"));
}

const handoffs = (lines: string[]): string[] =>
  lines.filter((line) => line.includes(": handoff to ")).map((line) => line.slice(line.indexOf("] ") + 2));

const RELAY = ["scout: handoff to fixer", "fixer: handoff to verifier", "verifier: handoff to reporter"];

describe("the Omega team", () => {
  it("has four agents, and each may hand off only to the next one", (t) => {
    const world = new FakeWorld(tempDir(t), { issues: [] });
    const book = new NightBook(world.dir, {
      runId: "n", startedAt: "", endedAt: null, status: "running", stopReason: null, queue: []
    });
    const { scout, fixer, verifier, reporter } = createAgents({ deps: world.deps("n"), book } as NightContext);
    const members = [scout, fixer, verifier, reporter];
    assert.deepEqual(members.map((member) => member.spec.handoffs), [["fixer"], ["verifier"], ["reporter"], undefined]);
    const steps = chowkidarTeam(members).nodes.filter((node) => node.kind === "agent");
    assert.deepEqual(steps.map((node) => [node.config?.agentId, node.handoffs]), [
      ["scout", "route"], ["fixer", "route"], ["verifier", "route"], ["reporter", undefined]
    ]);
  });

  it("passes every issue along the whole team, and names an agent on every line", async (t) => {
    const world = new FakeWorld(tempDir(t), { issues: [testIssue(1), testIssue(2)] });
    await run(world);
    const lines = logLines(world);
    assert.deepEqual(handoffs(lines), [...RELAY, ...RELAY]);
    for (const line of lines) assert.match(line, /^\S+Z \[[\w-]+\] (?:scout|fixer|verifier|reporter|chowkidar): \S/);
  });

  it("sends a rejected fix down the same path, so nothing goes unrecorded", async (t) => {
    const diff = { files: [], linesChanged: 0, addedLines: [] };
    const world = new FakeWorld(tempDir(t), { issues: [testIssue(1)], worker: { status: "failed", summary: "gave up" }, diff });
    const night = await run(world);
    assert.deepEqual(handoffs(logLines(world)), RELAY);
    assert.equal(night.queue[0]?.result?.outcome, "rejected");
  });
});

describe("a kill inside each agent", () => {
  const cases: { agent: string; hangAt: Scenario["hangAt"]; effect: Effect["type"]; repeated: Partial<Record<Effect["type"], number>> }[] = [
    // SonarQube is also asked once at the end of a night, to count what is still open. That is the last "poll" here.
    { agent: "Scout", hangAt: "poll", effect: "poll", repeated: { poll: 3 } },
    { agent: "Fixer", hangAt: "worker", effect: "worker", repeated: { poll: 2, worker: 2, workspace: 2 } },
    { agent: "Verifier", hangAt: "after_merge", effect: "merged", repeated: { poll: 2 } },
    { agent: "Reporter", hangAt: "writer", effect: "writer", repeated: { poll: 3, writer: 2 } }
  ];
  for (const { agent, hangAt, effect, repeated } of cases) {
    it(`${agent}: only the work that was cut off runs again, and nothing is merged twice`, async (t) => {
      const world = await killDuring(t, { issues: [testIssue(1)], hangAt }, effect);
      const night = await run(world, true);
      assert.equal(night.status, "finished");
      assert.equal(night.queue[0]?.result?.outcome, "merged");
      for (const type of ["poll", "workspace", "worker", "tests", "push", "pr_opened", "merged", "writer"] as const) {
        assert.equal(world.effects(type).length, repeated[type] ?? 1, type);
      }
    });
  }
});

describe("the report's wording", () => {
  const report = (world: FakeWorld): string => readFileSync(path.join(world.dir, "runs", "night", "report.md"), "utf8");
  const play = async (t: TestContext, wording: string | undefined): Promise<FakeWorld> => {
    const world = new FakeWorld(tempDir(t), { issues: [testIssue(1)], fixGate: "ERROR", wording });
    await run(world);
    return world;
  };

  it("adds the model's words and keeps the counts and the original reason", async (t) => {
    const world = await play(t, '{"greeting":"A quiet night.","rejected":{"item1":"SonarQube was not happy with it."}}');
    assert.match(report(world), /A quiet night\./);
    assert.match(report(world), /\| 1 \| 0 \| 1 \|/);
    assert.match(report(world), /quality gate is ERROR\n {2}- In plain words: SonarQube was not happy with it\./);
  });

  it("falls back to the plain report when the model is down or states a false fact", async (t) => {
    const plain = report(await play(t, undefined));
    const world = await play(t, '{"greeting":"Everything was merged.","rejected":{"item1":"It was slow."}}');
    assert.equal(report(world), plain);
    assert.equal(logLines(world).some((line) => line.includes("reporter: the model's wording was not used: the greeting talks about a merge")), true);
  });
});
