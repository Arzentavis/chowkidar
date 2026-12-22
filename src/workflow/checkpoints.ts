import path from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { readJson, writeJsonAtomic } from "../services/files.ts";

interface SavedCheckpoint {
  workflowRunId: string;
  checkpoint: AgentWorkflowCheckpoint;
}

/** One checkpoint file per issue and workflow. Each save replaces the last one in a single step. */
export class CheckpointFile {
  private readonly file: string;

  constructor(runDir: string, issueKey: string, folder: "checkpoints" | "team" = "checkpoints") {
    this.file = path.join(runDir, folder, `${issueKey.replaceAll(/[^\w-]/g, "_")}.json`);
  }

  save(workflowRunId: string, checkpoint: AgentWorkflowCheckpoint): void {
    writeJsonAtomic(this.file, { workflowRunId, checkpoint } satisfies SavedCheckpoint);
  }

  load(): AgentWorkflowCheckpoint | undefined {
    return readJson<SavedCheckpoint>(this.file)?.checkpoint;
  }
}

/** What a step returned, as saved in a checkpoint. */
export function stepOutput(checkpoint: AgentWorkflowCheckpoint, stepId: string): unknown {
  const nodes = checkpoint.state.nodes as Record<string, { content?: unknown }> | undefined;
  return nodes?.[stepId]?.content;
}
