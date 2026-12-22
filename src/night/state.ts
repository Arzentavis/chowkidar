import path from "node:path";
import { redactJson } from "../redact.ts";
import { readJson, writeJsonAtomic } from "../services/files.ts";
import type { IssueState, QueuedIssue } from "../types.ts";

export interface QueueItem {
  issue: QueuedIssue;
  result: IssueState | null;
  error: string | null;
  /** When Scout handed the issue over. A started issue is always carried through, even after the time is up. */
  startedAt?: string;
}

/** The facts of one night, saved in night.json. The report is built from this and nothing else. */
export interface NightState {
  runId: string;
  startedAt: string;
  endedAt: string | null;
  /** "stopped" means an outside failure cut the night short, so the next run carries on with it. */
  status: "running" | "stopped" | "finished";
  stopReason: string | null;
  queue: QueueItem[];
  /** Watch mode: when to stop polling. Null for a night that ends when its queue is empty. */
  until?: string | null;
  polls?: number;
  lastPollAt?: string | null;
  /** Open issues that Scout would still queue, counted when the night ended. Null when SonarQube could not be asked. */
  eligibleOpen?: number | null;
}

export const NIGHT_FILE = "night.json";

export function loadNight(runsDir: string, runId: string): NightState | undefined {
  return readJson<NightState>(path.join(runsDir, runId, NIGHT_FILE));
}

/** One night's facts in memory, with the file they are saved to. */
export class NightBook {
  readonly runDir: string;
  readonly state: NightState;

  constructor(runDir: string, state: NightState) {
    this.runDir = runDir;
    this.state = state;
  }

  /** This file is committed to git, so secrets are masked on the way out. */
  save(): void {
    writeJsonAtomic(path.join(this.runDir, NIGHT_FILE), redactJson(this.state));
  }

  item(issueKey: string): QueueItem {
    const found = this.state.queue.find((item) => item.issue.key === issueKey);
    if (found === undefined) throw new Error(`Issue ${issueKey} is not in tonight's queue.`);
    return found;
  }
}
