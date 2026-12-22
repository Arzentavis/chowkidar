import type { IssueState } from "../types.ts";
import type { NightState } from "../workflow/night-run.ts";

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

function title(state: Pick<IssueState, "issue">): string {
  const { rule, file, line } = state.issue;
  const place = line === null ? file : `${file}:${line}`;
  return `\`${rule}\` in \`${place}\``;
}

function link(label: string, url: string | null): string {
  return url === null ? "" : ` ([${label}](${url}))`;
}

function section(heading: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : [`## ${heading}`, "", ...lines, ""];
}

function rejectedLines(state: IssueState): string[] {
  const reasons = (state.rejection?.reasons ?? []).map((reason) => `  - ${oneLine(reason.text)}`);
  if (state.revert?.status === "merged") reasons.push(`  - It was merged, then reverted${link("revert", state.revert.prUrl)}`);
  return [`- ${title(state)}${link("pull request", state.prUrl)}`, ...reasons];
}

/** The morning report. It is built only from saved state, so it can be written again at any time. */
export function morningReport(night: NightState): string {
  const done = night.queue.flatMap((item) => (item.result === null ? [] : [item.result]));
  const merged = done.filter((state) => state.outcome === "merged");
  const rejected = done.filter((state) => state.outcome === "rejected");
  const skipped = done.filter((state) => state.outcome === "skipped");
  const waiting = night.queue.filter((item) => item.result === null);
  const attention = rejected.filter((state) => state.revert?.status === "needs_human");
  const ended = night.endedAt === null ? "still running" : `ended ${night.endedAt}`;

  return [
    `# Chowkidar report: ${night.runId}`,
    "",
    `Started ${night.startedAt}, ${ended}.`,
    ...(night.stopReason === null ? [] : ["", `**Stopped early:** ${oneLine(night.stopReason)}`]),
    "",
    "| Tried | Merged | Rejected |",
    "| ---: | ---: | ---: |",
    `| ${merged.length + rejected.length} | ${merged.length} | ${rejected.length} |`,
    "",
    ...section(
      "Needs you",
      attention.map(
        (state) =>
          `- ${title(state)}: an unproven fix is still on main${link("fix", state.prUrl)}. ` +
          `The revert was not merged${link("revert", state.revert?.prUrl ?? null)}: ${oneLine(state.revert?.note ?? "")}`
      )
    ),
    ...section("Rejected", rejected.flatMap(rejectedLines)),
    ...section("Merged", merged.map((state) => `- ${title(state)}${link("pull request", state.prUrl)}`)),
    ...section("Skipped", skipped.map((state) => `- ${title(state)}: ${oneLine(state.skipped ?? "")}`)),
    ...section(
      "Not finished",
      waiting.map((item) => `- ${title(item)}: ${item.error === null ? "not started" : oneLine(item.error)}`)
    )
  ].join("\n");
}
