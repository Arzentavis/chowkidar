import { timeIsUp, type NightContext } from "../night/context.ts";
import type { ToolReply } from "../team/rules-provider.ts";
import type { QueuedIssue } from "../types.ts";
import { isProtected } from "../verifier/rules.ts";
import type { Deps } from "../workflow/deps.ts";

interface ScoutOptions {
  /** The open issues, when they have been read already. */
  open?: readonly QueuedIssue[];
  /** Issues that are in tonight's queue already. */
  skip?: ReadonlySet<string>;
  /** How many more issues fit into the night. */
  room?: number;
}

/** Scout: reads the open issues and picks the ones that are safe to try tonight. */
export async function scout(deps: Pick<Deps, "config" | "sonar" | "memory">, options: ScoutOptions = {}): Promise<QueuedIssue[]> {
  const { rules, limits } = deps.config;
  const allowed = new Set(rules.allow);
  const open = options.open ?? (await deps.sonar.openIssues(rules.allow));
  const finished = await deps.memory.finishedKeys();
  return open
    .filter((issue) => allowed.has(issue.rule))
    .filter((issue) => !finished.has(issue.key) && options.skip?.has(issue.key) !== true)
    .filter((issue) => !isProtected(issue.file, limits, issue.rule))
    .slice(0, Math.max(0, options.room ?? limits.maxIssuesPerNight));
}

/** For the report: how many open issues are still there for another night. Without an answer the night still ends normally. */
export async function countEligible(deps: Deps): Promise<number | null> {
  try {
    return (await scout(deps, { room: Number.POSITIVE_INFINITY })).length;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    deps.log.write("night", "scout", `the issues that are still open could not be counted: ${reason}`);
    return null;
  }
}

/** One poll of SonarQube. A repeat after a kill finds what is queued already and adds only what is missing. */
export async function pollSonar(context: NightContext): Promise<ToolReply> {
  const { deps, book, desk } = context;
  const night = book.state;
  const number = (night.polls ?? 0) + 1;
  if (timeIsUp(context)) return { say: "The time is up, so nothing was polled" };
  let open: QueuedIssue[];
  try {
    open = await deps.sonar.openIssues(deps.config.rules.allow);
  } catch (error) {
    deps.log.write("night", "scout", `poll ${number}: failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
  const picked = await scout(deps, {
    open,
    skip: new Set(night.queue.map((item) => item.issue.key)),
    room: deps.config.limits.maxIssuesPerNight - night.queue.length
  });
  night.queue.push(...picked.map((issue) => ({ issue, result: null, error: null })));
  night.polls = number;
  night.lastPollAt = deps.now().toISOString();
  book.save();
  for (const item of night.queue) {
    if (item.result === null) await desk.addIssue(item.issue.key);
  }
  deps.log.write("night", "scout", `poll ${number}: ${open.length} open, ${picked.length} new`);
  return { say: `Queued ${picked.length} issues` };
}

/** Marks a queued issue as started and passes it on. */
export function takeIssue({ deps, book }: NightContext, issueKey: string): ToolReply {
  const item = book.item(issueKey);
  item.startedAt ??= deps.now().toISOString();
  book.save();
  deps.log.write(issueKey, "scout", `took ${item.issue.rule} in ${item.issue.file}`);
  return { say: "One issue is ready to fix", handoff: { job: "issue", issueKey } };
}
