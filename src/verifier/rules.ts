import type { Limits } from "../config.ts";
import type { GateEvidence, Reason, TestEvidence, Verdict } from "../types.ts";
import { isOnlyForMechanicalPaths } from "./mechanical.ts";

/*
 * The Verifier's rules. Plain functions: no model, no network, no files.
 * Every rule asks for proof, so missing evidence is a rejection and never a pass.
 */

export interface DiffEvidence {
  files: string[];
  linesChanged: number;
  addedLines: string[];
}

export interface MergeEvidence {
  tests: TestEvidence | null;
  gate: GateEvidence | null;
  /** The commit that was tested and pushed. */
  headSha: string | null;
  /** The main commit the fix was built and tested on. */
  baseSha: string | null;
  /** The main commit right now. */
  mainSha: string;
}

/** Comments that hide a finding instead of fixing it. */
const SUPPRESSIONS = [
  "NOSONAR",
  "eslint-disable",
  "@ts-ignore",
  "@ts-nocheck",
  "@ts-expect-error",
  "@SuppressWarnings",
  "# noqa",
  "#pragma warning disable"
];

function verdict(reasons: Reason[]): Verdict {
  return { pass: reasons.length === 0, reasons };
}

function problem(text: string): Reason {
  return { text, retryable: false };
}

function temporary(text: string): Reason {
  return { text, retryable: true };
}

/** Matches a path against a glob with `**`, `*` and `?`. Case is ignored, as it is on Windows. */
export function matchesGlob(file: string, glob: string): boolean {
  const pattern = glob
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "**") return ".*";
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      return part.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`);
    })
    .join("");
  return new RegExp(`^${pattern}$`, "i").test(file);
}

type Protection = Pick<Limits, "protectedPaths" | "mechanicalRules" | "mechanicalPaths">;

/** Without a rule, every protected path counts. A mechanical rule opens the mechanical paths, and only those. */
export function isProtected(file: string, limits: Protection, rule?: string): boolean {
  if (rule !== undefined && isOnlyForMechanicalPaths(rule) && !limits.mechanicalPaths.some((glob) => matchesGlob(file, glob))) return true;
  const opened = rule !== undefined && limits.mechanicalRules.includes(rule) ? limits.mechanicalPaths : [];
  return limits.protectedPaths.some((glob) => !opened.includes(glob) && matchesGlob(file, glob));
}

/** Is the file protected, but open for this rule? Then only the rule's own edit is allowed in it. */
export function isOpenedFor(file: string, limits: Protection, rule: string): boolean {
  return isProtected(file, limits) && !isProtected(file, limits, rule);
}

/** Is the change small, in the right place, and a real fix? */
export function checkDiff(diff: DiffEvidence, issueFile: string, limits: Limits, rule?: string): Verdict {
  if (diff.files.length === 0) return verdict([problem("The fixer changed nothing")]);
  const reasons: Reason[] = [];
  if (!diff.files.includes(issueFile)) reasons.push(problem(`The fix does not touch ${issueFile}, where the issue is`));
  if (diff.files.length > limits.maxFilesChanged) {
    reasons.push(problem(`The fix changes ${diff.files.length} files; the limit is ${limits.maxFilesChanged}`));
  }
  if (diff.linesChanged > limits.maxLinesChanged) {
    reasons.push(problem(`The fix changes more than ${limits.maxLinesChanged} lines`));
  }
  const protectedFiles = diff.files.filter((file) => isProtected(file, limits, rule));
  if (protectedFiles.length > 0) reasons.push(problem(`The fix changes protected files: ${protectedFiles.join(", ")}`));
  const hidden = SUPPRESSIONS.filter((marker) =>
    diff.addedLines.some((line) => line.toLowerCase().includes(marker.toLowerCase()))
  );
  if (hidden.length > 0) reasons.push(problem(`The fix hides the issue with ${hidden.join(", ")}`));
  return verdict(reasons);
}

export function checkTests(tests: TestEvidence | null): Verdict {
  if (tests === null) return verdict([problem("The tests were not run")]);
  return verdict(tests.passed ? [] : [problem(`Tests failed: ${tests.summary}`)]);
}

function checkGate(gate: GateEvidence | null, headSha: string | null): Reason[] {
  if (gate?.status == null) {
    const seen = gate?.analysedCommit == null ? "" : ` (the newest analysis is of commit ${gate.analysedCommit})`;
    return [temporary(`SonarQube did not finish analysing the pull request in time${seen}`)];
  }
  const reasons: Reason[] = [];
  if (headSha === null || gate.analysedCommit !== headSha) {
    reasons.push(temporary("The quality gate result is for a different commit"));
  }
  // Only OK is a pass. WARN and NONE are not.
  if (gate.status !== "OK") reasons.push(problem(`The pull request quality gate is ${gate.status}`));
  if (gate.sameRuleIssues === null) reasons.push(temporary("The pull request's new issues could not be counted"));
  else if (gate.sameRuleIssues > 0) reasons.push(problem("The pull request adds a new issue of the same rule"));
  return reasons;
}

/** May this pull request be merged? */
export function checkBeforeMerge(evidence: MergeEvidence): Verdict {
  const reasons = [...checkTests(evidence.tests).reasons, ...checkGate(evidence.gate, evidence.headSha)];
  if (evidence.baseSha !== evidence.mainSha) {
    reasons.push(temporary("Main moved while the fix was being checked, so the tests no longer prove the merged result"));
  }
  return verdict(reasons);
}

/** After the merge: did main's own analysis close the issue? A null status means the analysis never arrived. */
export function checkAfterMerge(issueStatus: string | null): Verdict {
  if (issueStatus === "FIXED") return verdict([]);
  if (issueStatus === null) {
    return verdict([problem("SonarQube did not analyse main in time after the merge, so the fix could not be proven")]);
  }
  return verdict([problem(`The issue is still ${issueStatus} on main after the merge`)]);
}
