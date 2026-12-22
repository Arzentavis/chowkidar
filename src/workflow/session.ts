import { SetupError } from "../preflight.ts";
import type { Deps } from "./deps.ts";
import { planNight, runNight, type Plan } from "./night-run.ts";

export interface Session {
  runsDir: string;
  again: boolean;
  /** Watch mode: keep going until then, whatever fails outside. Null ends the session at the first trouble. */
  until: Date | null;
  now: () => Date;
  createDeps: (runId: string) => Deps;
  preflight: (deps: Deps) => Promise<void>;
}

/** One command's work: an unfinished night first, then tonight's. Returns the exit code. */
export async function runSession(session: Session): Promise<number> {
  const { runsDir, now } = session;
  let plan = planNight(runsDir, now(), session.again);
  if (plan === null) console.log("Tonight's run is already finished. Use --again to start another.");
  while (plan !== null) {
    const deps = session.createDeps(plan.runId);
    const trouble = await attempt(session, plan, deps);
    if (trouble === null) {
      // After finishing an older night, go on to tonight's.
      plan = plan.resume ? planNight(runsDir, now(), false) : null;
    } else if (!(await waitToRetry(session.until, deps, trouble))) {
      return 1;
    }
  }
  return 0;
}

/** Works on one night. Returns what went wrong outside, or null when the night is finished. */
async function attempt({ preflight, runsDir, until }: Session, plan: Plan, deps: Deps): Promise<string | null> {
  try {
    await preflight(deps);
    const night = await runNight(plan, deps, runsDir, until);
    return night.status === "stopped" ? (night.stopReason ?? "the night stopped") : null;
  } catch (error) {
    // Waiting does not repair a wrong setup, so that is shown at once.
    if (until === null || error instanceof SetupError) throw error;
    return error instanceof Error ? error.message : String(error);
  }
}

/** Waits one poll interval, but not past the end time. Returns false when there is no time left to try again. */
async function waitToRetry(until: Date | null, deps: Deps, trouble: string): Promise<boolean> {
  if (until === null) return false;
  const now = deps.now().getTime();
  const next = Math.min(now + deps.config.watch.pollMs, until.getTime());
  if (next <= now) return false;
  deps.log.write("night", "chowkidar", `trying again at ${new Date(next).toISOString()} because of: ${trouble}`);
  await deps.sleep(next - now);
  return deps.now().getTime() < until.getTime();
}
