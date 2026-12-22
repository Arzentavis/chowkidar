import {
  DurableRunController,
  DurableRunWorker,
  FileDurableRunStore,
  type AgentSpec,
  type DurableRunRecord
} from "@future-agi/omega-core";
import { retryBusy } from "../services/files.ts";
import type { Team } from "../team/agents.ts";
import type { Job } from "../team/rules-provider.ts";
import { createRuntime } from "../team/team.ts";
import type { NightDesk } from "./context.ts";

type Store = FileDurableRunStore;

/**
 * Omega's file store gives up when another program, such as a virus scanner, holds its file open on Windows. Every
 * operation reads the file again first, so it can be repeated.
 */
export class SturdyRunStore extends FileDurableRunStore {
  override create(...args: Parameters<Store["create"]>): ReturnType<Store["create"]> {
    return retryBusy(() => super.create(...args));
  }
  override createIfAbsent(...args: Parameters<Store["createIfAbsent"]>): ReturnType<Store["createIfAbsent"]> {
    return retryBusy(() => super.createIfAbsent(...args));
  }
  override get(...args: Parameters<Store["get"]>): ReturnType<Store["get"]> {
    return retryBusy(() => super.get(...args));
  }
  override list(...args: Parameters<Store["list"]>): ReturnType<Store["list"]> {
    return retryBusy(() => super.list(...args));
  }
  override update(...args: Parameters<Store["update"]>): ReturnType<Store["update"]> {
    return retryBusy(() => super.update(...args));
  }
  override checkpoint(...args: Parameters<Store["checkpoint"]>): ReturnType<Store["checkpoint"]> {
    return retryBusy(() => super.checkpoint(...args));
  }
  override park(...args: Parameters<Store["park"]>): ReturnType<Store["park"]> {
    return retryBusy(() => super.park(...args));
  }
  override heartbeat(...args: Parameters<Store["heartbeat"]>): ReturnType<Store["heartbeat"]> {
    return retryBusy(() => super.heartbeat(...args));
  }
  override claim(...args: Parameters<Store["claim"]>): ReturnType<Store["claim"]> {
    return retryBusy(() => super.claim(...args));
  }
  override recoverStale(...args: Parameters<Store["recoverStale"]>): ReturnType<Store["recoverStale"]> {
    return retryBusy(() => super.recoverStale(...args));
  }
}

const HEARTBEAT_MS = 30_000;
const ACTIVE = new Set(["queued", "running", "paused"]);

function isJob(run: DurableRunRecord, job: Job, key?: string): boolean {
  return run.metadata?.job === job && (key === undefined || run.metadata.key === key);
}

/** The night's jobs, kept by Omega in runs/<night>/queue.json: polls, issues and the final report. */
export class NightQueue implements NightDesk {
  private readonly controller: DurableRunController;
  private readonly worker: DurableRunWorker;
  private readonly agents: Record<Job, AgentSpec>;
  private parkedBecause: string | null = null;

  constructor(file: string, createTeam: (desk: NightDesk) => Team) {
    const team = createTeam(this);
    this.agents = { poll: team.scout.spec, issue: team.launcher.spec, report: team.reporter.spec };
    this.controller = new DurableRunController({
      runtime: createRuntime([team.scout, team.launcher, team.reporter]),
      store: new SturdyRunStore(file),
      heartbeatIntervalMs: HEARTBEAT_MS
    });
    // Chowkidar's lock allows one process at a time, so any job still marked as running was left by a killed one.
    this.worker = new DurableRunWorker({ controller: this.controller, workerId: `chowkidar-${process.pid}`, recoverStaleAfterMs: 0 });
  }

  async addPoll(number: number): Promise<void> {
    await this.add("poll", String(number));
  }

  async addIssue(issueKey: string): Promise<void> {
    await this.add("issue", issueKey);
  }

  /** Runs one job to its end: first one that a killed process left behind, then the oldest one waiting. */
  async runNext(): Promise<{ trouble: string | null } | undefined> {
    const run = await this.worker.runOnce();
    return run === undefined ? undefined : { trouble: this.troubleIn(run) };
  }

  async park(jobId: string, reason: string): Promise<void> {
    this.parkedBecause = reason;
    await this.controller.pause(jobId, reason);
  }

  /** Carries on with the parked jobs. Returns what went wrong if one had to be parked again. */
  async resumeParked(): Promise<string | null> {
    for (const run of await this.controller.store.list("paused")) {
      const trouble = this.troubleIn(await this.controller.resume(run.id));
      if (trouble !== null) return trouble;
    }
    return null;
  }

  /** Drops waiting polls and issues, except the issues that have been started. */
  async cancelWaiting(started: ReadonlySet<string>, reason: string): Promise<void> {
    for (const run of await this.controller.store.list("queued")) {
      const key = run.metadata?.key;
      if (typeof key !== "string" || !started.has(key)) await this.controller.cancel(run.id, reason);
    }
  }

  /** Drops a report job that a killed process left behind. The night writes a new one when it really ends. */
  async cancelReports(): Promise<void> {
    for (const run of await this.controller.store.list()) {
      if (ACTIVE.has(run.status) && isJob(run, "report")) await this.controller.cancel(run.id, "The night was resumed");
    }
  }

  /** Runs the final report as a job of its own. Returns false when it did not get written. */
  async runReport(): Promise<boolean> {
    const input = JSON.stringify({ job: "report" });
    const run = await this.controller.start(this.agents.report, { input }, { metadata: { job: "report" } });
    return run.status === "succeeded";
  }

  private async add(job: Job, key: string): Promise<void> {
    // Checked and written in one step, so no issue is ever queued twice in a night.
    await this.controller.submitIfAbsent(
      this.agents[job],
      { input: JSON.stringify({ job, issueKey: key }) },
      (runs) => runs.some((run) => isJob(run, job, key) && run.status !== "failed"),
      { metadata: { job, key } }
    );
  }

  private troubleIn(run: DurableRunRecord): string | null {
    if (run.status === "succeeded" || run.status === "cancelled") return null;
    return (run.status === "paused" ? this.parkedBecause : run.error) ?? `a job ended as ${run.status}`;
  }
}
