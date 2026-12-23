import type { NightState, QueueItem } from "../night/state.ts";
import { isFinishedForGood } from "../services/memory.ts";
import { isOpen } from "../services/sonar.ts";
import type { IssueState } from "../types.ts";

/** The night's results in groups. Each issue is in exactly one, so tried = merged + rejected + reverted. */
export interface Tally {
  tried: number;
  merged: IssueState[];
  /** Rejected before the merge, or merged with a revert that still needs a person. */
  rejected: IssueState[];
  /** The part of `rejected` whose issue is no longer open. It is not a group of its own, so it is not added to tried. */
  cleared: IssueState[];
  /** Merged, not proven on main, and taken out again. */
  reverted: IssueState[];
  skipped: IssueState[];
  waiting: QueueItem[];
}

/** Reporter saved the status of a fix that never reached main. Without a clear answer the issue counts as open. */
function isCleared({ mergeSha, issueStatusOnMain: status }: IssueState): boolean {
  return mergeSha === null && status !== null && status !== "UNKNOWN" && !isOpen(status);
}

export function tally(night: NightState): Tally {
  const done = night.queue.flatMap((item) => (item.result === null ? [] : [item.result]));
  const merged = done.filter((state) => state.outcome === "merged");
  const failed = done.filter((state) => state.outcome === "rejected");
  const reverted = failed.filter((state) => state.revert?.status === "merged");
  const rejected = failed.filter((state) => !reverted.includes(state));
  return {
    tried: merged.length + failed.length,
    merged,
    rejected,
    cleared: rejected.filter(isCleared),
    reverted,
    skipped: done.filter((state) => state.outcome === "skipped"),
    waiting: night.queue.filter((item) => item.result === null)
  };
}

/** What only a person can do now. */
export interface NeedsYou {
  /** Unproven fixes that are still on main, because their revert was not merged. */
  onMain: IssueState[];
  stoppedBecause: string | null;
  /** Fixes that were turned down for good, and whose issue is still open. Chowkidar will not try these issues again. */
  byHand: IssueState[];
}

export function needsYou(night: NightState): NeedsYou {
  const { rejected, cleared, reverted } = tally(night);
  const onMain = rejected.filter((state) => state.revert?.status === "needs_human");
  return {
    onMain,
    stoppedBecause: night.stopReason,
    byHand: [...rejected, ...reverted].filter(
      (state) => !onMain.includes(state) && !cleared.includes(state) && isFinishedForGood(state)
    )
  };
}

export function countNeedsYou({ onMain, stoppedBecause, byHand }: NeedsYou): number {
  return onMain.length + byHand.length + (stoppedBecause === null ? 0 : 1);
}

/** Says in plain words why a fix was turned down, when the saved reason is raw output from a tool. */
export function plainReason(step: string, text: string): string {
  if (text.startsWith("Tests failed:")) return "The tests failed with this change.";
  if (step !== "fixer_fix") return text;
  return text.startsWith("tirion ran out of time")
    ? "tirion ran out of time before it finished the fix."
    : "tirion stopped with an error and left no change to check.";
}

const IST_OFFSET_MS = 330 * 60_000;

function minutes(time: number): string {
  return new Date(time).toISOString().slice(0, 16).replace("T", " ");
}

/** One moment in Indian and in universal time. India has no summer time, so the difference is always 5:30. */
export function istAndUtc(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : `${minutes(time + IST_OFFSET_MS)} IST (${minutes(time)} UTC)`;
}
