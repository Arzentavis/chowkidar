import assert from "node:assert/strict";
import { it } from "node:test";
import { istAndUtc } from "../src/report/facts.ts";
import { morningReport } from "../src/report/morning-report.ts";
import { newIssueState, type IssueState, type RevertState } from "../src/types.ts";
import type { NightState, QueueItem } from "../src/workflow/night-run.ts";
import { testIssue } from "./helpers/fake-world.ts";

function item(number: number, result: Partial<IssueState> | null, error: string | null = null): QueueItem {
  const issue = testIssue(number);
  return { issue, error, result: result === null ? null : { ...newIssueState("n", issue), ...result } };
}

function night(queue: QueueItem[], more: Partial<NightState> = {}): NightState {
  return {
    runId: "2026-12-22",
    startedAt: "2026-12-22T22:00:00.000Z",
    endedAt: "2026-12-23T04:00:00.000Z",
    status: "finished",
    stopReason: null,
    queue,
    ...more
  };
}

const rejection = (text: string, step = "verifier_merge", retryable = false) => ({ step, reasons: [{ text, retryable }] });
const revert = (status: RevertState["status"], note: string | null = null): RevertState => ({
  status, branch: "b", baseSha: "a", headSha: "h", prNumber: 9, prUrl: "https://example/9", tests: null, note
});

it("counts tried, merged, rejected and reverted, and gives the reasons", () => {
  const report = morningReport(
    night(
      [
        item(1, { outcome: "merged", prUrl: "https://example/1" }),
        item(2, { outcome: "rejected", rejection: rejection("The gate is\nERROR") }),
        item(3, { outcome: "rejected", mergeSha: "m", rejection: rejection("Still OPEN on main"), revert: revert("needs_human", "The gate is ERROR") }),
        item(4, { outcome: "skipped", skipped: "already FIXED" }),
        item(5, null),
        item(6, { outcome: "rejected", mergeSha: "m", rejection: rejection("Still OPEN on main"), revert: revert("merged") })
      ],
      { stopReason: "An unproven fix is on main", eligibleOpen: 7 }
    )
  );
  assert.match(report, /\n\nGood morning! 1 of 4 fixes were merged last night\. Something needs you, see below\.\n\n/);
  assert.match(report, /\| Tried \| Merged \| Rejected \| Reverted \|\n.*\n\| 4 \| 1 \| 2 \| 1 \|/);
  assert.match(report, /- Eligible issues still open: 7\n/);
  assert.match(report, /## Needs you\n\n- .*src\/file3\.ts.*https:\/\/example\/9.*\n- The night stopped early: An unproven fix is on main\n/);
  assert.match(report, /file2\.ts:3`: this will not be tried again/);
  assert.match(report, /src\/file2\.ts:3`\n {2}- The gate is ERROR/);
  assert.match(report, /## Reverted\n\n- .*src\/file6\.ts.*\n {2}- Still OPEN on main\n {2}- It was merged, then reverted/);
  assert.match(report, /## Skipped\n\n- .*already FIXED/);
  assert.match(report, /## Not finished\n\n- .*file5\.ts.*not started/);
});

it("lists a rejected issue that is no longer open on its own, and not under Needs you", () => {
  const report = morningReport(night([item(1, { outcome: "rejected", rejection: rejection("One place only"), issueStatusOnMain: "FIXED" })]));
  assert.match(report, /Nothing needs you\./);
  assert.match(report, /\| 1 \| 0 \| 1 \| 0 \|/);
  assert.match(report, /## Needs you\n\nNothing\.\n/);
  assert.match(report, /## Rejected, then cleared by a later fix\n\n- .*file1\.ts:3`\n {2}- One place only\n {2}- Status in SonarQube now: FIXED\n/);
  assert.deepEqual(report.match(/^## .*/gm), ["## Needs you", "## Rejected, then cleared by a later fix"]);
});

it("keeps a rejected issue under Needs you while it is open or its status is not known", () => {
  for (const issueStatusOnMain of ["OPEN", "CONFIRMED", "UNKNOWN", null]) {
    const report = morningReport(night([item(1, { outcome: "rejected", rejection: rejection("One place only"), issueStatusOnMain })]));
    assert.match(report, /## Needs you\n\n- .*file1\.ts:3`: this will not be tried again/, String(issueStatusOnMain));
    assert.deepEqual(report.match(/^## .*/gm), ["## Needs you", "## Rejected"], String(issueStatusOnMain));
  }
});

it("keeps an unproven fix that is still on main under Needs you, whatever the issue's status", () => {
  const state = { mergeSha: "m", rejection: rejection("Not analysed"), revert: revert("needs_human", "The gate is ERROR"), issueStatusOnMain: "FIXED" };
  const report = morningReport(night([item(1, { outcome: "rejected", ...state })]));
  assert.match(report, /## Needs you\n\n- .*file1\.ts:3`: an unproven fix is still on main/);
  assert.doesNotMatch(report, /cleared by a later fix/);
});

it("gives raw tool output a plain reason first, and keeps the original", () => {
  const report = morningReport(
    night([
      item(1, { outcome: "rejected", rejection: rejection("tirion exited with code 1: warning: stopped early", "fixer_fix", true) }),
      item(2, { outcome: "rejected", rejection: rejection("tirion ran out of time", "fixer_fix", true) }),
      item(3, { outcome: "rejected", rejection: rejection(`Tests failed: exit code 1\n${"x".repeat(1000)}`, "verifier_tests") })
    ])
  );
  assert.match(report, /- tirion stopped with an error and left no change to check\.\n {2}- Original message: tirion exited with code 1/);
  assert.match(report, /- tirion ran out of time before it finished the fix\./);
  assert.match(report, /- The tests failed with this change\.\n {2}- Original message: Tests failed: exit code 1 x+\.\.\. \(the rest is in night\.json\)/);
  // Only the third is rejected for good. The other two are tried again on another night.
  assert.match(report, /## Needs you\n\n- .*file3\.ts.*will not be tried again.*\n\n## Rejected/);
});

it("gives every time in IST and UTC, also when the date differs", () => {
  assert.equal(istAndUtc("2026-12-22T14:22:17.783Z"), "2026-12-22 19:52 IST (2026-12-22 14:22 UTC)");
  const report = morningReport(night([]));
  assert.match(report, /- Started: 2026-12-23 03:30 IST \(2026-12-22 22:00 UTC\)\n- Ended: 2026-12-23 09:30 IST \(2026-12-23 04:00 UTC\)/);
});

it("says so when nothing was tried and nothing needs you, and leaves out empty sections", () => {
  const report = morningReport(night([], { endedAt: null, status: "running" }));
  assert.match(report, /Good morning! No fix was tried last night\. Nothing needs you\./);
  assert.match(report, /- Ended: still running\n- Eligible issues still open: counted when the night ends/);
  assert.match(report, /\| 0 \| 0 \| 0 \| 0 \|/);
  assert.deepEqual(report.match(/^## .*/gm), ["## Needs you"]);
  assert.match(report, /## Needs you\n\nNothing\.\n/);
});

it("uses the model's greeting instead of the plain one, and keeps the counts", () => {
  const report = morningReport(night([item(1, { outcome: "merged" })]), { greeting: "Morning! It went well.", rejected: {} });
  assert.match(report, /\n\nMorning! It went well\.\n\n/);
  assert.doesNotMatch(report, /Good morning!/);
  assert.match(report, /\| 1 \| 1 \| 0 \| 0 \|/);
});
