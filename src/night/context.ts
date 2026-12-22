import type { Deps } from "../workflow/deps.ts";
import type { NightBook } from "./state.ts";

/** What the agents' tools may ask of the night's queue. */
export interface NightDesk {
  /** Queues an issue. It does nothing when the issue is already queued or done. */
  addIssue(issueKey: string): Promise<void>;
  /** Parks the job that is running now, to be resumed later, because something outside failed. */
  park(jobId: string, reason: string): Promise<void>;
}

export interface NightContext {
  deps: Deps;
  book: NightBook;
  desk: NightDesk;
}

/** In watch mode, no new fix starts after this turns true. */
export function timeIsUp({ deps, book }: Pick<NightContext, "deps" | "book">): boolean {
  const { until } = book.state;
  return typeof until === "string" && deps.now().getTime() >= Date.parse(until);
}
