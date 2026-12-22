import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { saveReport } from "../agents/reporter.ts";
import { countEligible } from "../agents/scout.ts";
import { NightQueue } from "../night/queue.ts";
import { NIGHT_FILE, NightBook, loadNight, type NightState } from "../night/state.ts";
import { workNight } from "../night/watch.ts";
import { createAgents } from "../team/agents.ts";
import type { Deps } from "./deps.ts";

export { REPORT_FILE } from "../agents/reporter.ts";
export { loadNight, type NightState, type QueueItem } from "../night/state.ts";

/** Every night that has saved facts, oldest first. */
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

function newNight(runId: string, now: Date, until: Date | null): NightState {
  return {
    runId,
    startedAt: now.toISOString(),
    endedAt: null,
    status: "running",
    stopReason: null,
    queue: [],
    until: until?.toISOString() ?? null,
    polls: 0,
    lastPollAt: null
  };
}

/** Starts a night, or carries on with a saved one. A resumed night keeps the end time it started with. */
export async function runNight(plan: Plan, deps: Deps, runsDir: string, until: Date | null = null): Promise<NightState> {
  const runDir = path.join(runsDir, plan.runId);
  const night = loadNight(runsDir, plan.runId) ?? newNight(plan.runId, deps.now(), until);
  Object.assign(night, { status: "running", stopReason: null, endedAt: null, eligibleOpen: undefined } satisfies Partial<NightState>);
  const book = new NightBook(runDir, night);
  book.save();

  const queue = new NightQueue(path.join(runDir, "queue.json"), (desk) => createAgents({ deps, book, desk }));
  await queue.cancelReports();
  await workNight({ deps, book, desk: queue }, queue);

  night.endedAt = deps.now().toISOString();
  night.eligibleOpen = await countEligible(deps);
  book.save();
  if (!(await queue.runReport())) saveReport({ book });
  // Last, so a night that is killed before its report is written still counts as unfinished.
  if (night.status === "running") night.status = "finished";
  book.save();
  return night;
}
