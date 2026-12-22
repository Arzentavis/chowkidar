import { existsSync } from "node:fs";
import path from "node:path";
import { loadNight } from "../night/state.ts";
import { REPORT_FILE, nightIds } from "../workflow/night-run.ts";

/**
 * What `chowkidar report` prints: counts, and where the report is. The report itself quotes test output, so its text
 * is never copied to the console, where it could end up in other logs.
 */
export function reportSummary(runsDir: string, request: string | undefined): string {
  const nights = nightIds(runsDir);
  // The name used below comes from the folder listing, so a request such as ..\.. can never become a path.
  const id = request === undefined ? nights.at(-1) : nights.find((night) => night === request);
  if (id === undefined) throw new Error(request === undefined ? "There are no runs yet." : "There is no run with that name.");
  const results = (loadNight(runsDir, id)?.queue ?? []).flatMap((item) => (item.result === null ? [] : [item.result]));
  const count = (outcome: string): number => results.filter((result) => result.outcome === outcome).length;
  const merged = count("merged");
  const rejected = count("rejected");
  const needYou = results.filter((result) => result.revert?.status === "needs_human").length;
  const file = path.join(runsDir, id, REPORT_FILE);
  return [
    `${merged + rejected} tried, ${merged} merged, ${rejected} rejected, ${needYou} need you`,
    existsSync(file) ? `Report: ${file}` : "The report is not written yet."
  ].join("\n");
}
