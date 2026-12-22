import { timeIsUp, type NightContext } from "./context.ts";
import type { NightQueue } from "./queue.ts";
import type { IssueState } from "../types.ts";
import type { NightState, QueueItem } from "./state.ts";

/** SonarQube's analysis did not arrive, or main moved. That says nothing about the fixes, so it must not end the night. */
function wasOnlyBadTiming({ rejection }: IssueState): boolean {
  return rejection?.step === "verifier_merge" && rejection.reasons.every((reason) => reason.retryable);
}

/** Something is wrong beyond one issue, so trying more tonight would not help. */
function reasonToStop(queue: readonly QueueItem[], maxInARow: number): string | null {
  const results = queue.flatMap((item) => (item.result === null ? [] : [item.result]));
  if (results.some((result) => result.revert?.status === "needs_human")) {
    return "An unproven fix is on main and its revert could not be merged";
  }
  const outcomes = results.filter((result) => !wasOnlyBadTiming(result)).map((result) => result.outcome).filter((outcome) => outcome !== "skipped");
  const inARow = outcomes.length - 1 - outcomes.findLastIndex((outcome) => outcome !== "rejected");
  return inARow >= maxInARow ? `${inARow} fixes in a row were rejected` : null;
}

function startedKeys(night: NightState): Set<string> {
  return new Set(night.queue.filter((item) => item.startedAt !== undefined).map((item) => item.issue.key));
}

/** Resumes parked jobs and queues again any issue whose job was lost. Returns what is still wrong, if anything. */
async function recover({ book }: NightContext, queue: NightQueue): Promise<string | null> {
  const trouble = await queue.resumeParked();
  if (trouble !== null) return trouble;
  for (const item of book.state.queue) {
    if (item.result === null) await queue.addIssue(item.issue.key);
  }
  return null;
}

async function waitForNextPoll({ deps, book }: NightContext, trouble: string | null): Promise<void> {
  const { lastPollAt, until } = book.state;
  const now = deps.now().getTime();
  // After trouble the wait counts from now, so a service that is down is not asked again at once.
  const from = trouble !== null || typeof lastPollAt !== "string" ? now : Date.parse(lastPollAt);
  const next = Math.min(from + deps.config.watch.pollMs, Date.parse(until ?? ""));
  if (trouble !== null) {
    deps.log.write("night", "chowkidar", `waiting until ${new Date(next).toISOString()} because of a problem outside: ${trouble}`);
  }
  if (next > now) await deps.sleep(next - now);
}

/** Runs the jobs that are waiting. Returns the first trouble, or null once the queue is empty. */
async function drain(context: NightContext, queue: NightQueue): Promise<string | null> {
  const { deps, book } = context;
  const night = book.state;
  for (;;) {
    night.stopReason = reasonToStop(night.queue, deps.config.limits.stopAfterConsecutiveRejections);
    if (isOver(context)) await queue.cancelWaiting(startedKeys(night), night.stopReason ?? "The time is up");
    const done = await queue.runNext();
    if (done === undefined) return null;
    if (done.trouble !== null) return done.trouble;
  }
}

function isOver(context: NightContext): boolean {
  return context.book.state.stopReason !== null || timeIsUp(context);
}

/**
 * Works through the night's jobs. Without an end time it returns when the queue is empty. With one, Scout polls again
 * whenever the queue is empty, until the time is up. An outside failure stops the night, or in watch mode waits for
 * the next poll and tries again.
 */
export async function workNight(context: NightContext, queue: NightQueue): Promise<void> {
  const night = context.book.state;
  const watching = typeof night.until === "string";
  if ((night.polls ?? 0) === 0) await queue.addPoll(1);
  let trouble = (await recover(context, queue)) ?? (await drain(context, queue));
  while (watching && !isOver(context)) {
    await waitForNextPoll(context, trouble);
    if (timeIsUp(context)) break;
    if (trouble === null) await queue.addPoll((night.polls ?? 0) + 1);
    trouble = (await recover(context, queue)) ?? (await drain(context, queue));
  }
  if (trouble !== null) {
    night.status = "stopped";
    night.stopReason = `A step kept failing: ${trouble}. The next run carries on from there.`;
  }
}
