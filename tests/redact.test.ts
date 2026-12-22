import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSecrets } from "../src/env.ts";
import { redact } from "../src/redact.ts";
import { outputTail } from "../src/services/process.ts";
import { toWorkerResult } from "../src/services/tirion.ts";
import { runNight } from "../src/workflow/night-run.ts";
import { FakeWorld, tempDir, testIssue } from "./helpers/fake-world.ts";

// Made up, and joined at run time so that secret scanners do not mistake them for real ones.
const SONAR = "5e0a".repeat(10);
const GITHUB = ["github", "pat", "Ab1".repeat(12)].join("_");
const OTHER = "plain-looking-value";

function useEnvFile(dir: string): void {
  const file = path.join(dir, ".env");
  writeFileSync(file, `SONAR_TOKEN=${SONAR}\nGITHUB_TOKEN=${GITHUB}\nEXTRA=${OTHER}\n`);
  loadSecrets(file);
}

describe("redact", () => {
  const shapes = {
    "a GitHub token": ["ghp", "a1B2".repeat(9)].join("_"),
    "a SonarQube token": ["sqp", "0f".repeat(20)].join("_"),
    "an API key": ["sk", "ant", "x9Y8".repeat(8)].join("-"),
    "a JWT": ["eyJhbGciOiJI", "eyJzdWIiOiIx", "c2lnbmF0dXJl"].join("."),
    "a private key": ["-----BEGIN RSA PRIVATE KEY-----", "MIIEabc", "-----END RSA PRIVATE KEY-----"].join("\n")
  };
  for (const [name, secret] of Object.entries(shapes)) {
    it(`masks ${name}`, () => {
      assert.equal(redact(`before ${secret} after`), "before [redacted] after");
    });
  }

  it("masks passwords in URLs, headers and assignments", () => {
    const value = "hunter2hunter2";
    for (const text of [`https://me:${value}@host/x`, `Authorization: Basic ${value}`, `DB_PASSWORD=${value}`, `"apiKey": "${value}"`]) {
      assert.doesNotMatch(redact(text), /hunter2/, text);
    }
  });

  it("masks secret-looking environment variables", (t) => {
    process.env.CHOWKIDAR_TEST_SECRET = "from-the-environment";
    t.after(() => delete process.env.CHOWKIDAR_TEST_SECRET);
    assert.equal(redact("x from-the-environment y"), "x [redacted] y");
  });

  it("leaves commits, issue keys, rules and links alone", () => {
    const text = `typescript:S1128 AZ6mcF67jyYpjzpNHc3W ${"3".repeat(40)} https://github.com/org/app/pull/7 src/token.ts:3`;
    assert.equal(redact(text), text);
  });

  it("masks before shortening, so no half token is left", (t) => {
    useEnvFile(tempDir(t));
    const result = { exitCode: 1, stdout: "", stderr: `${SONAR}${"x".repeat(1480)}`, timedOut: false };
    assert.doesNotMatch(outputTail(result), /5e0a/);
    const worker = toWorkerResult({ ...result, stderr: `${SONAR}${"x".repeat(480)}` }, undefined);
    assert.doesNotMatch(worker.summary, /5e0a/);
  });
});

describe("the committed run files", () => {
  it("hold no token, even when tests, tirion and errors print them", async (t) => {
    const leak = `${SONAR} ${GITHUB} ${OTHER}`;
    const world = new FakeWorld(tempDir(t), {
      issues: [testIssue(1), testIssue(2, { message: leak }), testIssue(3)],
      worker: { status: "done", summary: leak }
    });
    useEnvFile(world.dir);
    const deps = world.deps("one");
    let runs = 0;
    deps.checks.test = () => {
      runs += 1;
      return runs < 3 ? Promise.resolve({ passed: false, summary: leak }) : Promise.reject(new Error(leak));
    };
    const night = await runNight({ runId: "one", resume: false }, deps, world.dir);
    assert.equal(night.status, "stopped");

    for (const name of ["steps.log", "report.md", "night.json"]) {
      const text = readFileSync(path.join(world.dir, "one", name), "utf8");
      assert.match(text, /\[redacted\]/, name);
      for (const secret of [SONAR, GITHUB, OTHER]) assert.equal(text.includes(secret), false, name);
    }
  });

  it("are the only files in runs/ that git does not ignore", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const ignored = (file: string): boolean =>
      spawnSync("git", ["check-ignore", "--no-index", "--quiet", file], { cwd: root }).status === 0;
    for (const name of ["steps.log", "report.md", "night.json"]) assert.equal(ignored(`runs/2026-12-22/${name}`), false, name);
    for (const name of [
      "memory.jsonl", "chowkidar.lock", "2026-12-22/queue.json", "2026-12-22/queue.json.encrypted", "2026-12-22/team/AZ1.json", "2026-12-22/tirion-sessions.json", "2026-12-22/checkpoints/AZ1.json",
      "2026-12-22/night.json.tmp", "2026-12-22/other.log", "2026-12-22/.env"
    ]) {
      assert.equal(ignored(`runs/${name}`), true, name);
    }
    assert.equal(ignored(".env"), true);
  });
});
