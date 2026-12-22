import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { registerSecret } from "./redact.ts";

export interface Secrets {
  sonarToken: string;
  githubToken: string;
}

/** Names that must never reach a child process, whether they came from .env or from the shell. */
const SECRET_NAMES = new Set(["SONAR_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"]);

/** Reads secrets from the .env file only. The process environment is deliberately ignored. */
export function loadSecrets(file: string): Secrets {
  if (!existsSync(file)) throw new Error(`No .env file at ${file}. Copy .env.example to .env and fill it in.`);
  const values = parseEnv(readFileSync(file, "utf8"));
  const missing = ["SONAR_TOKEN", "GITHUB_TOKEN"].filter((name) => !values[name]?.trim());
  if (missing.length > 0) throw new Error(`Missing in .env: ${missing.join(", ")}`);
  const secrets = { sonarToken: values.SONAR_TOKEN?.trim() ?? "", githubToken: values.GITHUB_TOKEN?.trim() ?? "" };
  // Everything in .env is treated as secret, including names Chowkidar does not use.
  for (const value of Object.values(values)) registerSecret(value?.trim() ?? "");
  return secrets;
}

/** The environment for tests, git and other commands that may run code from the target repo. */
export function childEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([name]) => !SECRET_NAMES.has(name.toUpperCase())));
}
