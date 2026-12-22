import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  toolStep,
  type JsonObject
} from "@future-agi/omega-core";
import { tool } from "@future-agi/omega-sdk";
import { fixerBase, fixerCommit, fixerFix } from "../agents/fixer.ts";
import {
  verifierConfirm, verifierFinish, verifierGate, verifierMerge, verifierOpenPr, verifierRevertLand, verifierRevertOpen,
  verifierTests
} from "../agents/verifier.ts";
import { agentOfStep } from "../report/step-log.ts";
import type { IssueState } from "../types.ts";
import { CheckpointFile, stepOutput } from "./checkpoints.ts";
import type { Deps } from "./deps.ts";

interface Step {
  id: string;
  description: string;
  /** A step that does not apply passes the state on unchanged. */
  applies: (state: IssueState) => boolean;
  run: (state: IssueState, deps: Deps) => Promise<IssueState>;
}

const active = (state: IssueState): boolean => state.rejection === null && state.skipped === null;
const mergedButUnproven = (state: IssueState): boolean => state.rejection !== null && state.mergeSha !== null;

export const STEPS: readonly Step[] = [
  { id: "fixer_base", description: "Fetch main and re-read the issue", applies: active, run: fixerBase },
  { id: "fixer_fix", description: "Make a branch and run tirion on the issue", applies: active, run: fixerFix },
  { id: "fixer_commit", description: "Check the size and scope of the change, then commit it", applies: active, run: fixerCommit },
  { id: "verifier_tests", description: "Run the tests", applies: active, run: verifierTests },
  { id: "verifier_open_pr", description: "Push the branch and open a pull request", applies: active, run: verifierOpenPr },
  { id: "verifier_gate", description: "Wait for the pull request's quality gate", applies: active, run: verifierGate },
  { id: "verifier_merge", description: "Merge the pull request, or close it", applies: active, run: verifierMerge },
  { id: "verifier_confirm", description: "Check on main that the issue is gone", applies: active, run: verifierConfirm },
  { id: "verifier_revert_open", description: "Open a pull request that reverts the fix", applies: mergedButUnproven, run: verifierRevertOpen },
  {
    id: "verifier_revert_land",
    description: "Merge the revert",
    applies: (state) => state.revert?.status === "open",
    run: verifierRevertLand
  },
  { id: "verifier_finish", description: "Clean up and record the outcome", applies: () => true, run: verifierFinish }
];

const LAST_STEP = "verifier_finish";
const ATTEMPTS = 3;

/** Omega stores and passes plain JSON, so the state is copied through JSON at this one boundary. */
function toJson(state: IssueState): JsonObject {
  return JSON.parse(JSON.stringify(state)) as JsonObject;
}

function describe(before: IssueState, after: IssueState): string {
  if (after.rejection !== null && before.rejection === null) {
    return `rejected: ${after.rejection.reasons.map((reason) => reason.text).join("; ")}`;
  }
  if (after.skipped !== null && before.skipped === null) return `skipped: ${after.skipped}`;
  if (after.revert !== null && after.revert !== before.revert) return `revert ${after.revert.status} ${after.revert.prUrl ?? ""}`.trim();
  if (after.outcome !== null) return `outcome: ${after.outcome}`;
  if (after.prUrl !== before.prUrl) return `done ${after.prUrl}`;
  return "done";
}

function createRunner(deps: Deps, checkpoints: CheckpointFile, issueKey: string, lastStep: string): AgentWorkflowRunner {
  const tools = new ToolRegistry();
  for (const step of STEPS) {
    tools.register(
      tool({
        name: step.id,
        description: step.description,
        inputSchema: { type: "object", properties: { state: { type: "object" } }, required: ["state"] },
        execute: async (input: JsonObject) => {
          const state = input.state as unknown as IssueState;
          if (!step.applies(state)) return toJson(state);
          deps.log.write(issueKey, agentOfStep(step.id), `${step.id}: started`);
          const next = await step.run(state, deps);
          deps.log.write(issueKey, agentOfStep(step.id), `${step.id}: ${describe(state, next)}`);
          return toJson(next);
        }
      })
    );
  }
  return new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    // Omega's tool journal would refuse to repeat a step that was cut off. Ours are written to be repeated, so it stays off.
    journal: false,
    ...(lastStep === LAST_STEP ? {} : { breakpoints: { after: [lastStep] } }),
    onEvent: (event) => {
      // Omega waits for this handler, so each checkpoint is on disk before the next step starts.
      if (event.kind === "workflow.checkpointed" && event.checkpoint !== undefined) {
        checkpoints.save(event.workflowRunId, event.checkpoint);
      }
      if (event.kind === "workflow.step.retrying" || event.kind === "workflow.step.failed") {
        const verb = event.kind === "workflow.step.retrying" ? "failed, trying again" : "failed";
        const stepId = event.nodeId ?? "workflow";
        deps.log.write(issueKey, agentOfStep(stepId), `${stepId}: ${verb}: ${event.error ?? "unknown error"}`);
      }
    }
  });
}

function issueWorkflow(retryBackoffMs: number) {
  const steps = STEPS.map((step, index) => {
    const previous = STEPS[index - 1];
    const source = previous === undefined ? "{{input.state}}" : `{{nodes.${previous.id}.content}}`;
    return toolStep(step.id, step.id, {
      arguments: { state: source },
      retry: { maxAttempts: ATTEMPTS, backoffMs: retryBackoffMs }
    });
  });
  return defineWorkflow({ id: "chowkidar-issue", name: "Fix one SonarQube issue", steps: [inputStep(), ...steps] }).workflow;
}

function savedResult(checkpoints: CheckpointFile, stepId: string): IssueState | undefined {
  const saved = checkpoints.load();
  return saved === undefined ? undefined : (stepOutput(saved, stepId) as IssueState | undefined);
}

/** The saved outcome of an issue that has been through every step. */
export function finishedIssue(runDir: string, issueKey: string): IssueState | undefined {
  return savedResult(new CheckpointFile(runDir, issueKey), LAST_STEP);
}

/**
 * Takes one issue from its last saved step to an outcome, or only as far as `lastStep`. When that step is already
 * done, its saved result is returned and nothing runs. It throws when a step keeps failing for an outside reason; the
 * checkpoint then lets a later run carry on from there.
 */
export async function runIssue(initial: IssueState, deps: Deps, runDir: string, lastStep = LAST_STEP): Promise<IssueState> {
  const checkpoints = new CheckpointFile(runDir, initial.issue.key);
  const saved = checkpoints.load();
  const finished = savedResult(checkpoints, lastStep);
  if (finished !== undefined) return finished;

  const runner = createRunner(deps, checkpoints, initial.issue.key, lastStep);
  const workflow = issueWorkflow(deps.retryBackoffMs);
  const input = { input: { state: toJson(initial) } };
  if (saved !== undefined) {
    // A checkpoint of a failure names no next step.
    const stepId = saved.nextNodeIds[0] ?? lastStep;
    deps.log.write(initial.issue.key, agentOfStep(stepId), "carrying on from the last checkpoint");
  }
  const run = saved === undefined ? await runner.run(workflow, input) : await runner.resume(workflow, input, { checkpoint: saved });

  // A run that was asked to stop early ends as "waiting" at its breakpoint, which is a success here.
  const result = savedResult(checkpoints, lastStep);
  if (run.status === "failed" || result === undefined) {
    const failure = run.steps.findLast((step) => step.status === "failed");
    throw new Error(`${failure?.nodeId ?? "workflow"}: ${failure?.error ?? run.status}`);
  }
  return result;
}
