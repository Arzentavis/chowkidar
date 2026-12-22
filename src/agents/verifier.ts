import type { GateEvidence, IssueState, QueuedIssue, Reason, RevertState } from "../types.ts";
import { checkAfterMerge, checkBeforeMerge, checkTests } from "../verifier/rules.ts";
import { BRANCH_PREFIX } from "../services/git.ts";
import type { Deps } from "../workflow/deps.ts";
import { must, reject } from "../workflow/state.ts";
import { fixTitle, issueTrailer } from "./fixer.ts";

/*
 * Verifier: plain code, no model. It gathers evidence, asks the rules, and acts on the answer.
 * Main only ever changes through a pull request, and that includes reverts.
 * Each step can be repeated after a crash: it looks for work it has already done before doing it.
 */

export async function verifierTests(state: IssueState, deps: Deps): Promise<IssueState> {
  const tests = await deps.checks.test(must(state.worktree, "worktree"));
  const verdict = checkTests(tests);
  return verdict.pass ? { ...state, tests } : reject({ ...state, tests }, "verifier_tests", verdict.reasons);
}

export async function verifierOpenPr(state: IssueState, deps: Deps): Promise<IssueState> {
  const branch = must(state.branch, "branch");
  let pr = await deps.github.findPullRequest(branch);
  if (pr === null) {
    await deps.git.push(must(state.worktree, "worktree"), must(state.headSha, "headSha"), branch);
    pr = await deps.github.createPullRequest({
      branch,
      base: deps.config.target.mainBranch,
      title: fixTitle(state.issue),
      body: fixBody(state.issue)
    });
  }
  return { ...state, prNumber: pr.number, prUrl: pr.url };
}

export async function verifierGate(state: IssueState, deps: Deps): Promise<IssueState> {
  const gate = await waitForGate(must(state.prNumber, "prNumber"), must(state.headSha, "headSha"), deps);
  if (gate.status !== null) {
    gate.sameRuleIssues = await deps.sonar.countPullRequestIssues(must(state.prNumber, "prNumber"), state.issue.rule);
  }
  return { ...state, gate };
}

export async function verifierMerge(state: IssueState, deps: Deps): Promise<IssueState> {
  const prNumber = must(state.prNumber, "prNumber");
  const result = await land(
    {
      prNumber,
      headSha: must(state.headSha, "headSha"),
      baseSha: must(state.baseSha, "baseSha"),
      tests: state.tests,
      gate: state.gate,
      title: `${fixTitle(state.issue)} (#${prNumber})`,
      message: issueTrailer(state.issue)
    },
    deps
  );
  if (result.merged) {
    await deps.github.deleteBranch(must(state.branch, "branch"));
    return { ...state, mergeSha: result.sha };
  }
  const pr = await deps.github.pullRequest(prNumber);
  if (pr.state === "open") {
    const list = result.reasons.map((reason) => `- ${reason.text}`).join("\n");
    await deps.github.closePullRequest(prNumber, `Chowkidar did not merge this fix:\n\n${list}`);
  }
  await deps.github.deleteBranch(must(state.branch, "branch"));
  return reject(state, "verifier_merge", result.reasons);
}

export async function verifierConfirm(state: IssueState, deps: Deps): Promise<IssueState> {
  const mergeSha = must(state.mergeSha, "mergeSha");
  const analysed = await poll(deps, async () => {
    const commit = await deps.sonar.latestMainCommit();
    if (commit === null) return null;
    if (commit === mergeSha) return true;
    // Several pushes can share one analysis, so an analysis of a later commit also covers this merge.
    await deps.git.fetchMain();
    return (await deps.git.isAncestor(mergeSha, commit)) ? true : null;
  });
  const issueStatusOnMain = analysed === null ? null : await settledIssueStatus(state.issue.key, deps);
  const verdict = checkAfterMerge(issueStatusOnMain);
  const next = { ...state, issueStatusOnMain };
  return verdict.pass ? next : reject(next, "verifier_confirm", verdict.reasons);
}

/** Undoes a merge that did not fix the issue, on a branch and pull request of its own. */
export async function verifierRevertOpen(state: IssueState, deps: Deps): Promise<IssueState> {
  const mergeSha = must(state.mergeSha, "mergeSha");
  const name = `revert-${mergeSha.slice(0, 10)}`;
  // The remote branch always has the same name, so a repeat of this step finds what a killed one left behind and replaces it.
  const branch = `${BRANCH_PREFIX}${name}`;
  const leftover = await deps.github.findPullRequest(branch);
  if (leftover?.state === "open") {
    await deps.github.closePullRequest(leftover.number, "Chowkidar was restarted and is opening this revert again.");
  }
  await deps.github.deleteBranch(branch);

  const baseSha = await deps.git.fetchMain();
  const workspace = await deps.git.createWorkspace(baseSha, name);
  try {
    const title = `revert: ${fixTitle(state.issue)}`;
    const headSha = await deps.git.revertCommit(workspace.worktree, mergeSha, `${title}\n\nThis reverts commit ${mergeSha}.`);
    const revert: RevertState = {
      status: "open", branch, baseSha, headSha, prNumber: null, prUrl: null, tests: null, note: null
    };
    if (headSha === null) {
      return { ...state, revert: { ...revert, status: "needs_human", note: "The revert conflicts with later changes on main" } };
    }
    await deps.git.push(workspace.worktree, headSha, branch);
    const pr = await deps.github.createPullRequest({
      branch,
      base: deps.config.target.mainBranch,
      title,
      body: `Reverts #${state.prNumber}. ${state.rejection?.reasons.map((reason) => reason.text).join(". ") ?? ""}`
    });
    await deps.checks.setup(workspace.worktree);
    const tests = await deps.checks.test(workspace.worktree);
    return { ...state, revert: { ...revert, prNumber: pr.number, prUrl: pr.url, tests } };
  } finally {
    await deps.git.removeWorkspace(workspace);
  }
}

export async function verifierRevertLand(state: IssueState, deps: Deps): Promise<IssueState> {
  const revert = must(state.revert, "revert");
  const prNumber = must(revert.prNumber, "revert.prNumber");
  const headSha = must(revert.headSha, "revert.headSha");
  const gate = await waitForGate(prNumber, headSha, deps);
  // A revert brings the old issue back on purpose, so its return is not held against it. The gate itself still has to be green.
  if (gate.status !== null) gate.sameRuleIssues = 0;
  const title = `revert: ${fixTitle(state.issue)} (#${prNumber})`;
  const result = await land(
    { prNumber, headSha, baseSha: revert.baseSha, tests: revert.tests, gate, title, message: `Reverts ${state.mergeSha}` },
    deps
  );
  if (result.merged) {
    await deps.github.deleteBranch(revert.branch);
    return { ...state, revert: { ...revert, status: "merged" } };
  }
  const note = result.reasons.map((reason) => reason.text).join("; ");
  return { ...state, revert: { ...revert, status: "needs_human", note } };
}

export async function verifierFinish(state: IssueState, deps: Deps): Promise<IssueState> {
  if (state.worktree !== null && state.branch !== null) {
    await deps.git.removeWorkspace({ worktree: state.worktree, branch: state.branch });
  }
  if (state.skipped !== null) return { ...state, outcome: "skipped" };
  if (state.rejection !== null) return { ...state, outcome: "rejected" };
  must(state.mergeSha, "mergeSha");
  return { ...state, outcome: "merged" };
}

interface Landing {
  prNumber: number;
  headSha: string;
  baseSha: string;
  tests: IssueState["tests"];
  gate: GateEvidence | null;
  title: string;
  message: string;
}

type LandResult = { merged: true; sha: string } | { merged: false; reasons: Reason[] };

/** Merges a pull request if the rules allow it. This is the only place Chowkidar changes main. */
async function land(change: Landing, deps: Deps): Promise<LandResult> {
  const before = await deps.github.pullRequest(change.prNumber);
  // A crash can hit between GitHub's merge and our checkpoint. The merge then already happened, under these same rules.
  if (before.merged) return { merged: true, sha: must(before.mergeSha, "merge commit") };
  const verdict = checkBeforeMerge({ ...change, mainSha: await deps.git.fetchMain() });
  if (!verdict.pass) return { merged: false, reasons: verdict.reasons };
  if (before.state === "closed") return stopped("Someone closed the pull request", false);

  let blocked = "";
  const sha = await poll(deps, async () => {
    const result = await deps.github.merge(change.prNumber, change.headSha, change.title, change.message);
    if (result.status === "merged") return result.sha;
    // Usually a required check that is still running.
    blocked = result.message;
    return null;
  });
  return sha === null ? stopped(`GitHub did not allow the merge: ${blocked}`, true) : { merged: true, sha };
}

function stopped(text: string, retryable: boolean): LandResult {
  return { merged: false, reasons: [{ text, retryable }] };
}

async function waitForGate(prNumber: number, headSha: string, deps: Deps): Promise<GateEvidence> {
  let analysedCommit: string | null = null;
  const status = await poll(deps, async () => {
    const analysis = await deps.sonar.pullRequest(prNumber);
    analysedCommit = analysis?.commit ?? null;
    return analysis?.commit === headSha ? analysis.gateStatus : null;
  });
  return { status, analysedCommit, sameRuleIssues: null };
}

/** Reads the issue a few times, because the issue search can lag slightly behind the analysis. */
async function settledIssueStatus(key: string, deps: Deps): Promise<string> {
  let status = "UNKNOWN";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    status = (await deps.sonar.issue(key))?.status ?? "UNKNOWN";
    if (status === "FIXED") return status;
    await deps.sleep(deps.config.sonar.pollMs);
  }
  return status;
}

/** Asks until there is an answer or the analysis time limit passes. Null means there was no answer in time. */
async function poll<T>(deps: Deps, ask: () => Promise<T | null>): Promise<T | null> {
  const deadline = deps.now().getTime() + deps.config.sonar.analysisTimeoutMs;
  for (;;) {
    const answer = await ask();
    if (answer !== null) return answer;
    if (deps.now().getTime() >= deadline) return null;
    await deps.sleep(deps.config.sonar.pollMs);
  }
}

function fixBody(issue: QueuedIssue): string {
  const line = issue.line === null ? "" : `, line ${issue.line}`;
  return [
    `Fixes one SonarQube issue: \`${issue.rule}\` in \`${issue.file}\`${line}.`,
    "",
    `> \`${issue.message.replaceAll("`", "'").replaceAll(/\s+/g, " ")}\``,
    "",
    "Opened by Chowkidar. It is merged only if the tests pass and this pull request's quality gate is green,",
    "and reverted through another pull request if the issue is still open on main afterwards.",
    "",
    issueTrailer(issue)
  ].join("\n");
}
