import { readFileSync } from "node:fs";
import path from "node:path";

export interface Config {
  target: { path: string; mainBranch: string; worktreeRoot: string };
  github: { repository: string };
  sonar: { baseUrl: string; projectKey: string; analysisTimeoutMs: number; pollMs: number };
  rules: { allow: string[] };
  commands: { setup: string | null; test: string; timeoutMs: number };
  fixer: { command: string; timeoutSeconds: number; maxModelRequests: number };
  limits: Limits;
}

export interface Limits {
  maxIssuesPerNight: number;
  maxFilesChanged: number;
  maxLinesChanged: number;
  stopAfterConsecutiveRejections: number;
  protectedPaths: string[];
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

  positive(name: string): number {
    const value = this.value(name);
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
}

const MINUTE = 60_000;

export function parseConfig(raw: unknown, baseDir: string): Config {
  if (typeof raw !== "object" || raw === null) throw new Error("The config file must hold a JSON object.");
  const read = new Reader(raw as Section);
  const targetPath = path.resolve(baseDir, read.text("target.path"));
  const worktreeRoot = read.optionalText("target.worktreeRoot");
  const config: Config = {
    target: {
      path: targetPath,
      mainBranch: read.text("target.mainBranch"),
      // Beside the target, not inside Chowkidar, so the target's tools never pick up Chowkidar's own config files.
      worktreeRoot: worktreeRoot === null ? `${targetPath}-chowkidar` : path.resolve(baseDir, worktreeRoot)
    },
    github: { repository: read.text("github.repository") },
    sonar: {
      baseUrl: read.text("sonar.baseUrl").replace(/\/$/, ""),
      projectKey: read.text("sonar.projectKey"),
      analysisTimeoutMs: read.positive("sonar.analysisTimeoutMinutes") * MINUTE,
      pollMs: read.positive("sonar.pollSeconds") * 1000
    },
    rules: { allow: read.list("rules.allow") },
    commands: {
      setup: read.optionalText("commands.setup"),
      test: read.text("commands.test"),
      timeoutMs: read.positive("commands.timeoutMinutes") * MINUTE
    },
    fixer: {
      command: read.text("fixer.command"),
      timeoutSeconds: read.positive("fixer.timeoutMinutes") * 60,
      maxModelRequests: read.positive("fixer.maxModelRequests")
    },
    limits: {
      maxIssuesPerNight: read.positive("limits.maxIssuesPerNight"),
      maxFilesChanged: read.positive("limits.maxFilesChanged"),
      maxLinesChanged: read.positive("limits.maxLinesChanged"),
      stopAfterConsecutiveRejections: read.positive("limits.stopAfterConsecutiveRejections"),
      protectedPaths: read.list("limits.protectedPaths")
    }
  };
  if (!config.sonar.baseUrl.startsWith("https://")) read.problems.push("sonar.baseUrl must start with https://");
  if (!/^[\w.-]+\/[\w.-]+$/.test(config.github.repository)) read.problems.push("github.repository must look like owner/name");
  if (!config.rules.allow.every((rule) => /^[\w-]+:[\w-]+$/.test(rule))) {
    read.problems.push("rules.allow entries must look like typescript:S1128");
  }
  if (read.problems.length > 0) throw new Error(`Config problems:\n- ${read.problems.join("\n- ")}`);
  return config;
}

export function loadConfig(file: string): Config {
  return parseConfig(JSON.parse(readFileSync(file, "utf8")), path.dirname(path.resolve(file)));
}
