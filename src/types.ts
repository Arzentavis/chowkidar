/** A SonarQube issue that Scout has queued. */
export interface QueuedIssue {
  key: string;
  rule: string;
  message: string;
  /** Path inside the target repo, with forward slashes. */
  file: string;
  line: number | null;
}

/** One reason a check failed. A retryable reason says nothing bad about the fix itself, so a later night may try again. */
export interface Reason {
  text: string;
  retryable: boolean;
}

export interface Verdict {
  pass: boolean;
  reasons: Reason[];
}

export interface TestEvidence {
  passed: boolean;
  summary: string;
}

/** What SonarQube Cloud said about one pull request. */
export interface GateEvidence {
  /** The gate status as reported, for example OK or ERROR. Null when no analysis of our commit arrived in time. */
  status: string | null;
  analysedCommit: string | null;
  /** Open issues of the same rule that the pull request itself introduces. */
  sameRuleIssues: number | null;
}

export interface RevertState {
  status: "open" | "merged" | "needs_human";
  branch: string;
  baseSha: string;
  headSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  tests: TestEvidence | null;
  note: string | null;
}

export type Outcome = "merged" | "rejected" | "skipped";

/** Everything known about one issue. It is plain JSON because Omega saves it in each checkpoint. */
export interface IssueState {
  runId: string;
  issue: QueuedIssue;
  baseSha: string | null;
  worktree: string | null;
  branch: string | null;
  fixSummary: string | null;
  headSha: string | null;
  tests: TestEvidence | null;
  prNumber: number | null;
  prUrl: string | null;
  gate: GateEvidence | null;
  mergeSha: string | null;
  issueStatusOnMain: string | null;
  rejection: { step: string; reasons: Reason[] } | null;
  skipped: string | null;
  revert: RevertState | null;
  outcome: Outcome | null;
}

export function newIssueState(runId: string, issue: QueuedIssue): IssueState {
  return {
    runId,
    issue,
    baseSha: null,
    worktree: null,
    branch: null,
    fixSummary: null,
    headSha: null,
    tests: null,
    prNumber: null,
    prUrl: null,
    gate: null,
    mergeSha: null,
    issueStatusOnMain: null,
    rejection: null,
    skipped: null,
    revert: null,
    outcome: null
  };
}
