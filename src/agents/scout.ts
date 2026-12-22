import type { QueuedIssue } from "../types.ts";
import { isProtected } from "../verifier/rules.ts";
import type { Deps } from "../workflow/deps.ts";

/** Scout: reads the open issues and picks the ones that are safe to try tonight. */
export async function scout(deps: Pick<Deps, "config" | "sonar" | "memory">): Promise<QueuedIssue[]> {
  const { rules, limits } = deps.config;
  const allowed = new Set(rules.allow);
  const [open, finished] = await Promise.all([deps.sonar.openIssues(rules.allow), deps.memory.finishedKeys()]);
  return open
    .filter((issue) => allowed.has(issue.rule))
    .filter((issue) => !finished.has(issue.key))
    .filter((issue) => !isProtected(issue.file, limits))
    .slice(0, limits.maxIssuesPerNight);
}
