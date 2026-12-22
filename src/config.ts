import { readFileSync } from "node:fs";
import path from "node:path";
import { pickFile, resolveInside } from "./safe-path.ts";
import { splitCommand } from "./services/command-line.ts";
import { MECHANICAL_RULES, mechanicalEdit } from "./verifier/mechanical.ts";

export interface Config {
  /** allowedRoot is the folder that holds Chowkidar's own folder. The other two paths must be inside it. */
  target: { path: string; mainBranch: string; worktreeRoot: string; allowedRoot: string };
  github: { repository: string };
  sonar: { baseUrl: string; organization: string | null; projectKey: string; analysisTimeoutMs: number; pollMs: number };
  rules: { allow: string[] };
  commands: { setup: string | null; test: string; timeoutMs: number };
  fixer: { command: string; model: string | null; effort: string | null; timeoutSeconds: number; maxModelRequests: number };
  watch: { pollMs: number };
  report: { useModel: boolean };
  limits: Limits;
}

export interface Limits {
  maxIssuesPerNight: number;
  maxFilesChanged: number;
  maxLinesChanged: number;
  stopAfterConsecutiveRejections: number;
  protectedPaths: string[];
  /** Rules whose fix is always the same small edit. They may be fixed in the mechanical paths, although those are protected. */
  mechanicalRules: string[];
  mechanicalPaths: string[];
}

type Section = Record<string, unknown>;

/** Reads values out of the config and collects every problem, so one run reports them all. */
class Reader {
  readonly problems: string[] = [];
  private readonly root: Section;

  constructor(root: Section) {
    this.root = root;
  }

  private value(name: string): unknown {
    const [section = "", key = ""] = name.split(".");
    const found = this.root[section];
    return typeof found === "object" && found !== null ? (found as Section)[key] : undefined;
  }

  text(name: string): string {
    const value = this.value(name);
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    this.problems.push(`${name} must be a non-empty string`);
    return "";
  }

  optionalText(name: string): string | null {
    return this.value(name) === undefined || this.value(name) === null ? null : this.text(name);
  }

  /** Runs a check that throws, and files its message under the setting's name. */
  check<T>(name: string, fallback: T, work: () => T): T {
    try {
      return work();
    } catch (error) {
      this.problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      return fallback;
    }
  }

  command(name: string): string {
    const line = this.text(name);
    if (line !== "") this.check(name, [], () => splitCommand(line));
    return line;
  }

  optionalCommand(name: string): string | null {
    return this.optionalText(name) === null ? null : this.command(name);
  }

  flag(name: string, fallback: boolean): boolean {
    const value = this.value(name) ?? fallback;
    if (typeof value === "boolean") return value;
    this.problems.push(`${name} must be true or false`);
    return fallback;
  }

  positive(name: string, fallback?: number): number {
    const value = this.value(name) ?? fallback;
    if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
    this.problems.push(`${name} must be a whole number above 0`);
    return 1;
  }

  list(name: string): string[] {
    const value = this.value(name);
    if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item !== "")) {
      return value as string[];
    }
    this.problems.push(`${name} must be a non-empty list of strings`);
    return [];
  }

  optionalList(name: string): string[] {
    return this.value(name) === undefined ? [] : this.list(name);
  }
}

const MINUTE = 60_000;
const EFFORTS = ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** `home` is Chowkidar's own folder. Relative paths in the config start there. */
export function parseConfig(raw: unknown, home: string): Config {
  if (typeof raw !== "object" || raw === null) throw new Error("The config file must hold a JSON object.");
  const read = new Reader(raw as Section);
  const base = path.resolve(home);
  const allowedRoot = path.dirname(base);
  const folder = (name: string, value: string): string =>
    read.check(name, base, () => resolveInside(allowedRoot, path.resolve(base, value), "It"));
  const targetPath = folder("target.path", read.text("target.path"));
  const worktreeRoot = read.optionalText("target.worktreeRoot");
  const config: Config = {
    target: {
      path: targetPath,
      mainBranch: read.text("target.mainBranch"),
      // Beside the target, not inside Chowkidar, so the target's tools never pick up Chowkidar's own config files.
      worktreeRoot: folder("target.worktreeRoot", worktreeRoot ?? `${targetPath}-chowkidar`),
      allowedRoot
    },
    github: { repository: read.text("github.repository") },
    sonar: {
      baseUrl: read.text("sonar.baseUrl").replace(/\/$/, ""),
      organization: read.optionalText("sonar.organization"),
      projectKey: read.text("sonar.projectKey"),
      analysisTimeoutMs: read.positive("sonar.analysisTimeoutMinutes") * MINUTE,
      pollMs: read.positive("sonar.pollSeconds") * 1000
    },
    rules: { allow: read.list("rules.allow") },
    commands: {
      setup: read.optionalCommand("commands.setup"),
      test: read.command("commands.test"),
      timeoutMs: read.positive("commands.timeoutMinutes") * MINUTE
    },
    fixer: {
      command: read.text("fixer.command"),
      model: read.optionalText("fixer.model"),
      effort: read.optionalText("fixer.effort"),
      timeoutSeconds: read.positive("fixer.timeoutMinutes") * 60,
      maxModelRequests: read.positive("fixer.maxModelRequests")
    },
    watch: { pollMs: read.positive("watch.pollMinutes", 15) * MINUTE },
    report: { useModel: read.flag("report.useModel", true) },
    limits: {
      maxIssuesPerNight: read.positive("limits.maxIssuesPerNight"),
      maxFilesChanged: read.positive("limits.maxFilesChanged"),
      maxLinesChanged: read.positive("limits.maxLinesChanged"),
      stopAfterConsecutiveRejections: read.positive("limits.stopAfterConsecutiveRejections"),
      protectedPaths: read.list("limits.protectedPaths"),
      mechanicalRules: read.optionalList("limits.mechanicalRules"),
      mechanicalPaths: read.optionalList("limits.mechanicalPaths")
    }
  };
  if (!config.limits.mechanicalRules.every((rule) => mechanicalEdit(rule) !== undefined)) {
    read.problems.push(`limits.mechanicalRules may only hold ${MECHANICAL_RULES.join(", ")}`);
  }
  if (!config.limits.mechanicalPaths.every((glob) => config.limits.protectedPaths.includes(glob))) {
    read.problems.push("limits.mechanicalPaths must be entries of limits.protectedPaths");
  }
  if (config.fixer.model !== null && !/^\w[\w./:-]*$/.test(config.fixer.model)) {
    read.problems.push("fixer.model must be a model name such as claude-haiku-5-5");
  }
  if (config.fixer.effort !== null && !EFFORTS.includes(config.fixer.effort)) {
    read.problems.push(`fixer.effort must be one of ${EFFORTS.join(", ")}`);
  }
  if (!config.sonar.baseUrl.startsWith("https://")) read.problems.push("sonar.baseUrl must start with https://");
  if (!/^\w[\w./-]*$/.test(config.target.mainBranch) || config.target.mainBranch.includes("..")) {
    read.problems.push("target.mainBranch must be a plain branch name");
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(config.github.repository)) read.problems.push("github.repository must look like owner/name");
  if (!config.rules.allow.every((rule) => /^[\w-]+:[\w-]+$/.test(rule))) {
    read.problems.push("rules.allow entries must look like typescript:S1128");
  }
  if (read.problems.length > 0) throw new Error(`Config problems:\n- ${read.problems.join("\n- ")}`);
  return config;
}

/** Loads a config file, which must be directly in Chowkidar's own folder. */
export function loadConfig(name: string, home: string): Config {
  return parseConfig(JSON.parse(readFileSync(pickFile(home, name, "The config file"), "utf8")), home);
}
