import assert from "node:assert/strict";
import { it } from "node:test";
import { morningReport } from "../src/report/morning-report.ts";
import { newIssueState, type IssueState } from "../src/types.ts";
import type { NightState, QueueItem } from "../src/workflow/night-run.ts";
import { testIssue } from "./helpers/fake-world.ts";

function item(number: number, result: Partial<IssueState> | null, error: string | null = null): QueueItem {
  const issue = testIssue(number);
  return { issue, error, result: result === null ? null : { ...newIssueState("n", issue), ...result } };
}

const rejection = (text: string) => ({ step: "verifier_merge", reasons: [{ text, retryable: false }] });

it("counts tried, merged and rejected, and gives the reasons", () => {
  const night: NightState = {
    runId: "2026-12-22",
    startedAt: "2026-12-22T22:00:00.000Z",
    endedAt: "2026-12-23T04:00:00.000Z",
    status: "finished",
    stopReason: "An unproven fix is on main",
    queue: [
      item(1, { outcome: "merged", prUrl: "https://example/1" }),
      item(2, { outcome: "rejected", rejection: rejection("The gate is\nERROR") }),
      item(3, {
        outcome: "rejected",
        rejection: rejection("Still OPEN on main"),
        revert: {
          status: "needs_human", branch: "b", baseSha: "a", headSha: "h", prNumber: 9, prUrl: "https://example/9", tests: null,
          note: "The gate is ERROR"
        }
      }),
      item(4, { outcome: "skipped", skipped: "already FIXED" }),
      item(5, null)
    ]
  };
  const report = morningReport(night);
  assert.match(report, /\| 3 \| 1 \| 2 \|/);
  assert.match(report, /## Needs you\n\n- .*src\/file3\.ts.*https:\/\/example\/9/);
  assert.match(report, /src\/file2\.ts:3`\n {2}- The gate is ERROR/);
  assert.match(report, /## Skipped\n\n- .*already FIXED/);
  assert.match(report, /## Not finished\n\n- .*file5\.ts.*not started/);
});

it("leaves out empty sections", () => {
  const report = morningReport({ runId: "n", startedAt: "s", endedAt: null, status: "running", stopReason: null, queue: [] });
  assert.match(report, /\| 0 \| 0 \| 0 \|/);
  assert.doesNotMatch(report, /##/);
});
