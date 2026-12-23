import type { NightState } from "../night/state.ts";
import type { IssueState } from "../types.ts";
import { countNeedsYou, istAndUtc, needsYou, plainReason, tally, type NeedsYou, type Tally } from "./facts.ts";
import type { Wording } from "./wording.ts";

const MAX_DETAIL = 300;

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

function shorten(text: string): string {
  const line = oneLine(text);
  return line.length <= MAX_DETAIL ? line : `${line.slice(0, MAX_DETAIL)}... (the rest is in night.json)`;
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

function plainGreeting({ tried, merged }: Tally, needs: number): string {
  const result = tried === 0 ? "No fix was tried last night." : `${merged.length} of ${tried} fixes were merged last night.`;
  return `Good morning! ${result} ${needs === 0 ? "Nothing needs you." : "Something needs you, see below."}`;
}

function stillOpen(count: number | null | undefined): string {
  if (count === undefined) return "counted when the night ends";
  return count === null ? "unknown, because SonarQube could not be asked" : String(count);
}

function needsYouLines({ onMain, stoppedBecause, byHand }: NeedsYou): string[] {
  return [
    ...onMain.map(
      (state) =>
        `- ${title(state)}: an unproven fix is still on main${link("fix", state.prUrl)}. ` +
        `The revert was not merged${link("revert", state.revert?.prUrl ?? null)}: ${oneLine(state.revert?.note ?? "")}`
    ),
    ...(stoppedBecause === null ? [] : [`- The night stopped early: ${shorten(stoppedBecause)}`]),
    ...byHand.map((state) => `- ${title(state)}: this will not be tried again. Fix it by hand, or close the issue in SonarQube.`)
  ];
}

function failedLines(state: IssueState, inPlainWords: string | undefined): string[] {
  const reasons = (state.rejection?.reasons ?? []).flatMap(({ text }) => {
    const plain = plainReason(state.rejection?.step ?? "", text);
    // The original always stays, because code cannot catch every misleading sentence.
    return plain === text ? [`  - ${shorten(text)}`] : [`  - ${plain}`, `  - Original message: ${shorten(text)}`];
  });
  if (state.revert?.status === "merged") reasons.push(`  - It was merged, then reverted${link("revert", state.revert.prUrl)}`);
  if (inPlainWords !== undefined) reasons.push(`  - In plain words: ${inPlainWords}`);
  return [`- ${title(state)}${link("pull request", state.prUrl)}`, ...reasons];
}

/** The morning report. It is built only from saved facts, so it can be written again at any time. */
export function morningReport(night: NightState, wording?: Wording): string {
  const groups = tally(night);
  const { tried, merged, rejected, cleared, reverted, skipped, waiting } = groups;
  const needs = needsYou(night);
  const needsLines = needsYouLines(needs);
  const failed = (states: IssueState[]): string[] => states.flatMap((state) => failedLines(state, wording?.rejected[state.issue.key]));

  return [
    `# Chowkidar report: ${night.runId}`,
    "",
    wording?.greeting ?? plainGreeting(groups, countNeedsYou(needs)),
    "",
    `- Started: ${istAndUtc(night.startedAt)}`,
    `- Ended: ${night.endedAt === null ? "still running" : istAndUtc(night.endedAt)}`,
    `- Eligible issues still open: ${stillOpen(night.eligibleOpen)}`,
    "",
    "| Tried | Merged | Rejected | Reverted |",
    "| ---: | ---: | ---: | ---: |",
    `| ${tried} | ${merged.length} | ${rejected.length} | ${reverted.length} |`,
    "",
    ...section("Needs you", needsLines.length === 0 ? ["Nothing."] : needsLines),
    ...section("Rejected", failed(rejected.filter((state) => !cleared.includes(state)))),
    ...section(
      "Rejected, then cleared by a later fix",
      cleared.flatMap((state) => [...failed([state]), `  - Status in SonarQube now: ${state.issueStatusOnMain}`])
    ),
    ...section("Reverted", failed(reverted)),
    ...section("Merged", merged.map((state) => `- ${title(state)}${link("pull request", state.prUrl)}`)),
    ...section("Skipped", skipped.map((state) => `- ${title(state)}: ${oneLine(state.skipped ?? "")}`)),
    ...section(
      "Not finished",
      waiting.map((item) => `- ${title(item)}: ${item.error === null ? "not started" : oneLine(item.error)}`)
    )
  ].join("\n");
}
