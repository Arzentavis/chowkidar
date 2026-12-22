import { createMemoryEventLog, createMemoryScopeRef, type MemoryEventLog } from "@future-agi/omega-memory";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { IssueState } from "../types.ts";

export interface IssueMemory {
  /** Keys of issues that earlier nights finished, whether merged or rejected for good. */
  finishedKeys(): Promise<Set<string>>;
  remember(state: IssueState): Promise<void>;
}

const TAG = "chowkidar-finished";

/**
 * Keeps finished issues across nights in an Omega memory event log, a file that is only ever added to.
 * Omega's FileMemoryStore is not used, because it locks with symlinks and Windows refuses those without Developer Mode.
 */
export class FileIssueMemory implements IssueMemory {
  private readonly events: MemoryEventLog;
  private readonly projectKey: string;

  constructor(file: string, projectKey: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    // The anchor is a second file that detects tampering. A kill between the two writes would lock the log, so it is off.
    this.events = createMemoryEventLog({ filePath: file, anchor: false, vectorCache: false });
    this.projectKey = projectKey;
  }

  finishedKeys(): Promise<Set<string>> {
    const keys = this.events
      .list()
      .filter((event) => event.scope.workspaceId === this.projectKey && event.tags?.includes(TAG))
      .map((event) => event.metadata?.issueKey)
      .filter((key) => typeof key === "string");
    return Promise.resolve(new Set(keys));
  }

  async remember(state: IssueState): Promise<void> {
    if (!isFinishedForGood(state) || (await this.finishedKeys()).has(state.issue.key)) return;
    const reasons = state.rejection?.reasons.map((reason) => reason.text).join("; ") ?? "";
    this.events.append({
      kind: "observe",
      scope: createMemoryScopeRef({ id: `workspace:${this.projectKey}`, scope: "workspace", workspaceId: this.projectKey }),
      producer: { id: "chowkidar-verifier", source: "runtime" },
      content: { text: `${state.issue.rule} in ${state.issue.file} was ${state.outcome}. ${reasons}`.trim() },
      tags: [TAG],
      metadata: { issueKey: state.issue.key, runId: state.runId, outcome: state.outcome }
    });
  }
}

/** A rejection whose reasons are all temporary, such as a slow analysis, may be tried again on another night. */
export function isFinishedForGood(state: IssueState): boolean {
  if (state.outcome === "merged") return true;
  if (state.outcome !== "rejected") return false;
  return state.mergeSha !== null || (state.rejection?.reasons.some((reason) => !reason.retryable) ?? false);
}
