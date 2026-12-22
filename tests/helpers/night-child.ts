import path from "node:path";
import { runNight } from "../../src/workflow/night-run.ts";
import { FakeWorld, type Scenario } from "./fake-world.ts";

// Runs a night in a process of its own, so resume.test.ts can kill it.
const [dir = "", scenario = "{}"] = process.argv.slice(2);
const world = new FakeWorld(dir, JSON.parse(scenario) as Scenario);
await runNight({ runId: "night", resume: false }, world.deps(path.join("runs", "night")), path.join(dir, "runs"));
