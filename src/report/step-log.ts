import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { logLine } from "../log-text.ts";

/** Who a line is about. "chowkidar" is the program itself: preflight, and the job that starts the team. */
const AGENT_NAMES = ["scout", "fixer", "verifier", "reporter", "chowkidar"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export function isAgentName(name: string): name is AgentName {
  return (AGENT_NAMES as readonly string[]).includes(name);
}

/** Steps are named after their agent, as in "fixer_commit". */
export function agentOfStep(stepId: string): AgentName {
  const name = stepId.split("_")[0] ?? "";
  return isAgentName(name) ? name : "chowkidar";
}

/** Writes one timestamped line per event to runs/<night>/steps.log, and to the console. */
export class StepLog {
  private readonly file: string;
  private readonly now: () => Date;
  private readonly echo: (line: string) => void;

  constructor(runDir: string, now: () => Date = () => new Date(), echo: (line: string) => void = console.log) {
    mkdirSync(runDir, { recursive: true });
    this.file = path.join(runDir, "steps.log");
    this.now = now;
    this.echo = echo;
  }

  /** The subject is an issue key, or "night" for work on the whole night. */
  write(subject: string, agent: AgentName, message: string): void {
    // Messages can quote command output and answers from servers, so both parts are cleaned.
    const line = `${this.now().toISOString()} [${logLine(subject)}] ${agent}: ${logLine(message)}`;
    appendFileSync(this.file, `${line}\n`);
    this.echo(line);
  }
}
