import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NightContext } from "../night/context.ts";
import { redact } from "../redact.ts";
import { tally } from "../report/facts.ts";
import { morningReport } from "../report/morning-report.ts";
import { checkWording, wordingPrompt, type Wording } from "../report/wording.ts";
import type { ToolReply } from "../team/rules-provider.ts";
import { finishedIssue } from "../workflow/issue-workflow.ts";
import { must } from "../workflow/state.ts";

export const REPORT_FILE = "report.md";

/** Writes the report from the facts. With no wording it is the plain report. */
export function saveReport({ book }: Pick<NightContext, "book">, wording?: Wording): string {
  const file = path.join(book.runDir, REPORT_FILE);
  mkdirSync(book.runDir, { recursive: true });
  // The report is committed to git, so secrets are masked on the way out.
  writeFileSync(file, redact(morningReport(book.state, wording)));
  return file;
}

/** Records what Verifier decided. The result is read from the saved issue, not taken from the handoff. */
export async function recordResult(context: NightContext, issueKey: string): Promise<ToolReply> {
  const { deps, book } = context;
  const item = book.item(issueKey);
  const result = must(finishedIssue(book.runDir, issueKey), `outcome for ${issueKey}`);
  // Memory first: once the result is in night.json, a resumed night does not come back here.
  await deps.memory.remember(result);
  item.result = result;
  item.error = null;
  book.save();
  saveReport(context);
  deps.log.write(issueKey, "reporter", `recorded: ${result.outcome}`);
  return { say: `Recorded: ${result.outcome}` };
}

/** The final report. A model may reword it, and anything wrong with that wording means the plain report is used. */
export async function writeReport(context: NightContext): Promise<ToolReply> {
  await recheckRejected(context);
  const wording = await askForWording(context);
  const file = saveReport(context, wording);
  const how = wording === undefined ? "the plain report" : "the report with the model's wording";
  context.deps.log.write("night", "reporter", `wrote ${how} to ${file}`);
  return { say: "The report is written" };
}

/** A later fix may have cleared an issue whose own fix was rejected. Without an answer the issue still needs a person. */
async function recheckRejected({ deps, book }: NightContext): Promise<void> {
  // A fix that was merged has its status from Verifier, and its failed revert needs a person whatever the issue says.
  const rejected = tally(book.state).rejected.filter((state) => state.mergeSha === null);
  if (rejected.length === 0) return;
  // An answer from before a resume may be out of date.
  for (const state of rejected) state.issueStatusOnMain = null;
  try {
    for (const state of rejected) {
      const current = await deps.sonar.issue(state.issue.key);
      state.issueStatusOnMain = current === null ? "REMOVED" : current.status;
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    deps.log.write("night", "reporter", `not every rejected issue could be checked again: ${reason}`);
  }
  book.save();
}

async function askForWording({ deps, book }: NightContext): Promise<Wording | undefined> {
  const night = book.state;
  const tried = night.queue.some((item) => item.result?.outcome === "merged" || item.result?.outcome === "rejected");
  if (!deps.config.report.useModel || !tried || night.status === "stopped") return undefined;
  try {
    return checkWording(await deps.writer.write(wordingPrompt(night)), night);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    deps.log.write("night", "reporter", `the model's wording was not used: ${reason}`);
    return undefined;
  }
}
