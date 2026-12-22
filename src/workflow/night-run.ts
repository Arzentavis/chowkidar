import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scout } from "../agents/scout.ts";
import { morningReport } from "../report/morning-report.ts";
import { readJson, writeJsonAtomic } from "../services/files.ts";
import { newIssueState, type IssueState, type QueuedIssue } from "../types.ts";
import type { Deps } from "./deps.ts";
import { runIssue } from "./issue-workflow.ts";

export interface QueueItem {
  issue: QueuedIssue;
  result: IssueState | null;
  error: string | null;
}

export interface NightState {
  runId: string;
  startedAt: string;
  endedAt: string | null;
  /** "stopped" means an outside failure cut the night short, so the next run carries on with it. */
  status: "running" | "stopped" | "finished";
  stopReason: string | null;
  queue: QueueItem[];
}

const NIGHT_FILE = "night.json";
export const REPORT_FILE = "report.md";

export function loadNight(runsDir: string, runId: string): NightState | undefined {
  return readJson<NightState>(path.join(runsDir, runId, NIGHT_FILE));
}

/** Every night that has a saved queue, oldest first. */
export function nightIds(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(runsDir, entry.name, NIGHT_FILE)))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

export interface Plan {
  runId: string;
  /** Set when this carries on with a night that was cut short. */
  resume: boolean;
}

function localDate(now: Date): string {
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * Decides what to run. An unfinished night always comes first. Each date is one night, so a second start on the
 * same date does nothing unless `again` is set.
 */
export function planNight(runsDir: string, now: Date, again: boolean): Plan | null {
  const ids = nightIds(runsDir);
  const unfinished = ids.find((id) => loadNight(runsDir, id)?.status !== "finished");
  if (unfinished !== undefined) return { runId: unfinished, resume: true };
  const today = localDate(now);
  if (!ids.includes(today)) return { runId: today, resume: false };
  if (!again) return null;
  let number = 2;
  while (ids.includes(`${today}-${number}`)) number += 1;
  return { runId: `${today}-${number}`, resume: false };
}

export async function runNight(plan: Plan, deps: Deps, runsDir: string): Promise<NightState> {
  const runDir = path.join(runsDir, plan.runId);
  const file = path.join(runDir, NIGHT_FILE);
  const night = loadNight(runsDir, plan.runId) ?? (await startNight(plan.runId, deps));
  const save = (): void => writeJsonAtomic(file, night);
  Object.assign(night, { status: "running", stopReason: null, endedAt: null } satisfies Partial<NightState>);
  save();

  await workQueue(night, deps, runDir, save);

  if (night.status === "running") night.status = "finished";
  night.endedAt = deps.now().toISOString();
  // The report goes first. If this is killed in between, the night still counts as unfinished and the report is written again.
  writeFileSync(path.join(runDir, REPORT_FILE), morningReport(night));
  save();
  deps.log.write("night", "report", `written to ${path.join(runDir, REPORT_FILE)}`);
  return night;
}

async function startNight(runId: string, deps: Deps): Promise<NightState> {
  deps.log.write("night", "scout", "started");
  const issues = await scout(deps);
  deps.log.write("night", "scout", `queued ${issues.length} issues`);
  return {
    runId,
    startedAt: deps.now().toISOString(),
    endedAt: null,
    status: "running",
    stopReason: null,
    queue: issues.map((issue) => ({ issue, result: null, error: null }))
  };
}

async function workQueue(night: NightState, deps: Deps, runDir: string, save: () => void): Promise<void> {
  for (const [index, item] of night.queue.entries()) {
    try {
      item.result ??= await runIssue(newIssueState(night.runId, item.issue), deps, runDir);
      item.error = null;
      // Repeated for finished items too, in case an earlier process was killed right before this. It adds nothing twice.
      await deps.memory.remember(item.result);
    } catch (error) {
      item.error = error instanceof Error ? error.message : String(error);
      night.status = "stopped";
      night.stopReason = `A step kept failing: ${item.error}. The next run carries on from there.`;
    }
    save();
    if (night.status === "stopped") return;
    night.stopReason = reasonToStop(night.queue.slice(0, index + 1), deps.config.limits.stopAfterConsecutiveRejections);
    if (night.stopReason !== null) return;
  }
}

/** Something is wrong beyond one issue, so trying more tonight would not help. */
function reasonToStop(done: readonly QueueItem[], maxInARow: number): string | null {
  if (done.at(-1)?.result?.revert?.status === "needs_human") {
    return "An unproven fix is on main and its revert could not be merged";
  }
  const outcomes = done.map((item) => item.result?.outcome).filter((outcome) => outcome !== "skipped");
  const inARow = outcomes.length - 1 - outcomes.findLastIndex((outcome) => outcome !== "rejected");
  return inARow >= maxInARow ? `${inARow} fixes in a row were rejected` : null;
}
