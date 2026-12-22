import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/** Writes one timestamped line per step to runs/<night>/steps.log, and to the console. */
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

  write(subject: string, step: string, message: string): void {
    // Command output can span lines; the log keeps to one line per event.
    const text = message.split("\n").map((part) => part.trim()).filter((part) => part !== "").join(" | ");
    const line = `${this.now().toISOString()} [${subject}] ${step}: ${text}`;
    appendFileSync(this.file, `${line}\n`);
    this.echo(line);
  }
}
