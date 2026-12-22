import type { JsonObject, OmegaAgent, ToolDefinition, ToolExecutionContext } from "@future-agi/omega-core";
import { agent, tool } from "@future-agi/omega-sdk";
import { recordResult, writeReport } from "../agents/reporter.ts";
import { pollSonar, takeIssue } from "../agents/scout.ts";
import type { NightContext } from "../night/context.ts";
import { newIssueState, type IssueState } from "../types.ts";
import { runIssue } from "../workflow/issue-workflow.ts";
import { rulesProvider, type ToolReply } from "./rules-provider.ts";
import { runTeam } from "./team.ts";

/*
 * The team. Each agent has its own tools, and each tool is a thin wrapper around plain, tested code. The rules
 * provider makes the calls, so an agent cannot skip a check, invent a result or hand off to anyone else.
 */

export interface Team {
  scout: OmegaAgent;
  fixer: OmegaAgent;
  verifier: OmegaAgent;
  reporter: OmegaAgent;
  /** Not a member. The durable worker runs single agents, so this one's only tool starts or resumes the whole team. */
  launcher: OmegaAgent;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toJson(reply: ToolReply): JsonObject {
  return { ...reply };
}

function textIn(input: JsonObject | undefined, name: string): string {
  const value = input?.[name];
  if (typeof value !== "string") throw new Error(`The call has no ${name}.`);
  return value;
}

/** A tool of a team member. A failure ends the member's run, and with it the team's run, at a checkpoint. */
function issueTool(name: string, description: string, work: (issueKey: string) => Promise<ToolReply>): ToolDefinition {
  return tool({
    name,
    description,
    inputSchema: { issueKey: "string" },
    execute: async (input: JsonObject) => {
      try {
        return toJson(await work(textIn(input, "issueKey")));
      } catch (error) {
        return { error: messageOf(error) };
      }
    }
  });
}

/** A tool that a queued job calls directly. A failure parks the job, so a later resume calls the tool again. */
function jobTool(
  context: NightContext,
  name: string,
  description: string,
  work: (input: JsonObject) => Promise<ToolReply>,
  onFailure: (input: JsonObject, reason: string) => void = () => {}
): ToolDefinition {
  return tool({
    name,
    description,
    inputSchema: { type: "object", properties: { issueKey: { type: "string" } } },
    execute: async (input: JsonObject, run: ToolExecutionContext) => {
      try {
        return toJson(await work(input));
      } catch (error) {
        const reason = messageOf(error);
        onFailure(input, reason);
        await context.desk.park(textIn(run.metadata, "durableRunId"), reason);
        return { retry: true };
      }
    }
  });
}

/** Runs the issue workflow up to and including one step, or to the end. Finished steps are never repeated. */
function advance({ deps, book }: NightContext, issueKey: string, lastStep?: string): Promise<IssueState> {
  return runIssue(newIssueState(book.state.runId, book.item(issueKey).issue), deps, book.runDir, lastStep);
}

function fixSummary(state: IssueState): string {
  if (state.skipped !== null) return "There is nothing to fix";
  return state.rejection === null ? "The branch is ready" : "There is no usable fix";
}

export function createAgents(context: NightContext): Team {
  const shared = { model: rulesProvider.id, memory: false, learning: false } as const;

  const scout = agent({
    ...shared,
    id: "scout",
    name: "Scout",
    instructions: "Poll SonarQube for open issues that are safe to fix, and hand each queued issue to Fixer.",
    handoffs: ["fixer"],
    tools: [
      jobTool(context, "scout_poll_sonar", "Read the open issues and queue the safe ones", () => pollSonar(context)),
      issueTool("scout_take_issue", "Take one queued issue", (issueKey) => Promise.resolve(takeIssue(context, issueKey)))
    ]
  });

  const fixer = agent({
    ...shared,
    id: "fixer",
    name: "Fixer",
    instructions: "Fix one issue on its own branch, and hand the branch to Verifier.",
    handoffs: ["verifier"],
    tools: [
      issueTool("fixer_fix_issue", "Run tirion on the issue and commit the fix to a branch", async (issueKey) => {
        const state = await advance(context, issueKey, "fixer_commit");
        return { say: fixSummary(state), handoff: { job: "issue", issueKey, branch: state.branch, headSha: state.headSha } };
      })
    ]
  });

  const verifier = agent({
    ...shared,
    id: "verifier",
    name: "Verifier",
    instructions: "Test the branch, check its quality gate, merge or reject it, and hand the result to Reporter.",
    handoffs: ["reporter"],
    tools: [
      issueTool("verifier_judge_issue", "Apply the verifier rules, then merge, reject or revert", async (issueKey) => {
        const state = await advance(context, issueKey);
        return { say: `The issue was ${state.outcome}`, handoff: { job: "issue", issueKey, outcome: state.outcome } };
      })
    ]
  });

  const reporter = agent({
    ...shared,
    id: "reporter",
    name: "Reporter",
    instructions: "Record each result in night.json, and write the morning report from those facts.",
    tools: [
      issueTool("reporter_record_result", "Record one result and refresh the report", (issueKey) => recordResult(context, issueKey)),
      jobTool(context, "reporter_write_report", "Write the final morning report", () => writeReport(context))
    ]
  });

  const members = [scout, fixer, verifier, reporter];
  const launcher = agent({
    ...shared,
    id: "chowkidar",
    name: "Chowkidar",
    instructions: "Start or resume the team on one queued issue.",
    tools: [
      jobTool(
        context,
        "chowkidar_run_team",
        "Start or resume the team on one queued issue",
        async (input) => {
          const issueKey = textIn(input, "issueKey");
          // Recorded already: an earlier process was killed right after the team finished.
          if (context.book.item(issueKey).result === null) await runTeam(members, context, issueKey);
          return { say: "The team is done with this issue" };
        },
        (input, reason) => {
          context.book.item(textIn(input, "issueKey")).error = reason;
          context.book.save();
        }
      )
    ]
  });
  return { scout, fixer, verifier, reporter, launcher };
}
