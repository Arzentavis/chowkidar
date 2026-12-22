import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineTeam,
  type AgentWorkflow,
  type AgentWorkflowStreamEvent,
  type JsonObject,
  type OmegaAgent
} from "@future-agi/omega-core";
import type { NightContext } from "../night/context.ts";
import { isAgentName } from "../report/step-log.ts";
import { CheckpointFile } from "../workflow/checkpoints.ts";
import { rulesProvider } from "./rules-provider.ts";

/** A runtime that offers these agents' tools and the rules provider. */
export function createRuntime(agents: readonly OmegaAgent[]): OmegaRuntime {
  const tools = new ToolRegistry({ validateInput: true });
  for (const definition of agents.flatMap((item) => item.tools)) tools.register(definition);
  return new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(rulesProvider),
    // With its journal on, Omega refuses to repeat a tool that a kill cut off, and the job fails for good.
    // Chowkidar's tools are written to be repeated: each one continues from its own saved state.
    journal: false
  });
}

/**
 * The four agents in a fixed order. defineTeam alone runs them one after another and ignores their handoffs, so each
 * step is set to follow its agent's omega_handoff call. The next agent then starts with that handoff as its input.
 */
export function chowkidarTeam(members: readonly OmegaAgent[]): AgentWorkflow {
  const team = defineTeam({ id: "chowkidar-team", name: "Chowkidar", agents: members, handoff: "previous" });
  const nodes = team.nodes.map((node) => {
    if (node.kind !== "agent") return node;
    const config = Object.fromEntries(Object.entries(node.config ?? {}).filter(([name]) => name !== "inputFrom"));
    const handsOff = members.some((member) => member.spec.id === config.agentId && member.spec.handoffs !== undefined);
    return handsOff ? { ...node, config, handoffs: "route" as const } : { ...node, config };
  });
  return { ...team, nodes };
}

/** Reads the handoff that Omega has just routed, if this event is one. */
function routedHandoff(event: AgentWorkflowStreamEvent): { from: string; to: string } | undefined {
  if (event.kind !== "workflow.step.finished") return undefined;
  const output = event.step?.output as { omegaCommand?: { update?: JsonObject } } | undefined;
  const update = output?.omegaCommand?.update;
  const handoff = update?.handoff as { toAgentId?: unknown } | undefined;
  if (typeof update?.agentId !== "string" || typeof handoff?.toAgentId !== "string") return undefined;
  return { from: update.agentId, to: handoff.toAgentId };
}

/** Takes the team through one issue, from its last checkpoint if there is one. It throws when an agent fails. */
export async function runTeam(members: readonly OmegaAgent[], { deps, book }: NightContext, issueKey: string): Promise<void> {
  const checkpoints = new CheckpointFile(book.runDir, issueKey, "team");
  const runner = new AgentWorkflowRunner({
    runtime: createRuntime(members),
    agents: members.map((member) => member.spec),
    journal: false,
    onEvent: (event) => {
      const handoff = routedHandoff(event);
      if (handoff !== undefined && isAgentName(handoff.from)) deps.log.write(issueKey, handoff.from, `handoff to ${handoff.to}`);
      // Omega waits for this handler, so each checkpoint is on disk before the next agent starts.
      if (event.kind === "workflow.checkpointed" && event.checkpoint !== undefined) {
        checkpoints.save(event.workflowRunId, event.checkpoint);
      }
    }
  });
  const team = chowkidarTeam(members);
  const input = { input: { job: "issue", issueKey } };
  const saved = checkpoints.load();
  const run = saved === undefined ? await runner.run(team, input) : await runner.resume(team, input, { checkpoint: saved });
  if (run.status === "succeeded") return;
  throw new Error(run.steps.findLast((step) => step.status === "failed")?.error ?? `The team's run ended as ${run.status}`);
}
