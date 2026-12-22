import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkAfterMerge, checkBeforeMerge, checkDiff, checkTests, matchesGlob, type DiffEvidence, type MergeEvidence
} from "../src/verifier/rules.ts";
import type { Verdict } from "../src/types.ts";
import { testConfig } from "./helpers/fake-world.ts";

const limits = testConfig().limits;
const texts = (verdict: Verdict): string => verdict.reasons.map((reason) => reason.text).join("\n");

describe("checkDiff", () => {
  const good: DiffEvidence = { files: ["src/a.ts"], linesChanged: 2, addedLines: ["const a = 1;"] };
  const check = (change: Partial<DiffEvidence>): Verdict => checkDiff({ ...good, ...change }, "src/a.ts", limits);

  it("accepts a small change to the file with the issue", () => {
    assert.deepEqual(check({}), { pass: true, reasons: [] });
  });

  it("rejects an empty change", () => {
    assert.match(texts(check({ files: [], linesChanged: 0 })), /changed nothing/);
  });

  it("rejects a change that misses the file with the issue", () => {
    assert.match(texts(check({ files: ["src/b.ts"] })), /does not touch src\/a\.ts/);
  });

  it("allows exactly the limits and rejects one more", () => {
    const files = ["src/a.ts", "src/b.ts", "src/c.ts"];
    assert.equal(check({ files, linesChanged: limits.maxLinesChanged }).pass, true);
    assert.match(texts(check({ files: [...files, "src/d.ts"] })), /changes 4 files/);
    assert.match(texts(check({ linesChanged: limits.maxLinesChanged + 1 })), /more than 80 lines/);
  });

  for (const file of ["src/a.test.ts", "tests/a.ts", "package.json", "app/package.json", ".github/workflows/ci.yml", "sonar-project.properties", ".env"]) {
    it(`rejects a change to ${file}`, () => {
      assert.match(texts(check({ files: ["src/a.ts", file] })), /protected files/);
    });
  }

  for (const line of ["foo(); // NOSONAR", "foo(); // nosonar", "/* eslint-disable */", "// @ts-ignore", "// @ts-expect-error later"]) {
    it(`rejects hiding the issue with: ${line}`, () => {
      assert.match(texts(check({ addedLines: [line] })), /hides the issue/);
    });
  }

  it("reports every problem, not only the first", () => {
    const verdict = check({ files: ["package.json"], linesChanged: 999, addedLines: ["// NOSONAR"] });
    assert.equal(verdict.reasons.length, 4);
  });
});

describe("checkTests", () => {
  it("passes only when the tests ran and passed", () => {
    assert.equal(checkTests({ passed: true, summary: "" }).pass, true);
    assert.match(texts(checkTests({ passed: false, summary: "1 failing" })), /1 failing/);
    assert.match(texts(checkTests(null)), /not run/);
  });
});

describe("checkBeforeMerge", () => {
  const good: MergeEvidence = {
    tests: { passed: true, summary: "" },
    gate: { status: "OK", analysedCommit: "head", sameRuleIssues: 0 },
    headSha: "head",
    baseSha: "base",
    mainSha: "base"
  };
  const check = (change: Partial<MergeEvidence>): Verdict => checkBeforeMerge({ ...good, ...change });

  it("allows the merge when all the evidence is good", () => {
    assert.deepEqual(check({}), { pass: true, reasons: [] });
  });

  it("rejects failed or missing tests", () => {
    assert.equal(check({ tests: { passed: false, summary: "" } }).pass, false);
    assert.equal(check({ tests: null }).pass, false);
  });

  for (const status of ["ERROR", "WARN", "NONE", "ok", ""]) {
    it(`rejects a gate of "${status}"`, () => {
      const verdict = check({ gate: { status, analysedCommit: "head", sameRuleIssues: 0 } });
      assert.equal(verdict.pass, false);
      assert.equal(verdict.reasons[0]?.retryable, false);
    });
  }

  it("rejects a gate that never arrived, and lets a later night try again", () => {
    for (const gate of [null, { status: null, analysedCommit: null, sameRuleIssues: null }]) {
      const verdict = check({ gate });
      assert.equal(verdict.pass, false);
      assert.equal(verdict.reasons.every((reason) => reason.retryable), true);
    }
  });

  it("rejects a green gate that belongs to another commit", () => {
    assert.match(texts(check({ gate: { status: "OK", analysedCommit: "other", sameRuleIssues: 0 } })), /different commit/);
    assert.equal(check({ headSha: null }).pass, false);
  });

  it("rejects a new issue of the same rule, or an unknown count", () => {
    assert.match(texts(check({ gate: { status: "OK", analysedCommit: "head", sameRuleIssues: 1 } })), /new issue of the same rule/);
    assert.equal(check({ gate: { status: "OK", analysedCommit: "head", sameRuleIssues: null } }).pass, false);
  });

  it("rejects when main moved after the tests ran", () => {
    assert.match(texts(check({ mainSha: "newer" })), /Main moved/);
  });
});

describe("checkAfterMerge", () => {
  it("accepts only FIXED", () => {
    assert.equal(checkAfterMerge("FIXED").pass, true);
    for (const status of ["OPEN", "CONFIRMED", "ACCEPTED", "FALSE_POSITIVE", "UNKNOWN", null]) {
      assert.equal(checkAfterMerge(status).pass, false, String(status));
    }
  });
});

describe("matchesGlob", () => {
  it("handles *, ** and ?", () => {
    assert.equal(matchesGlob("package.json", "**/package.json"), true);
    assert.equal(matchesGlob("a/b/package.json", "**/package.json"), true);
    assert.equal(matchesGlob("a/my-package.json", "**/package.json"), false);
    assert.equal(matchesGlob("src/a/b.ts", "src/*.ts"), false);
    assert.equal(matchesGlob("src/a.ts", "src/?.ts"), true);
    assert.equal(matchesGlob("srcXa.ts", "src.a.ts"), false);
    assert.equal(matchesGlob("Tests/A.ts", "**/tests/**"), true);
  });
});
