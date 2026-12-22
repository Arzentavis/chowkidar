import { existsSync } from "node:fs";
import path from "node:path";

/*
 * The setup and test commands are written as one line in the config file, but they never go through a shell.
 * They are split into a program and its arguments here, and operators such as && are refused.
 */

const TOKEN = /(?:"[^"]*"|'[^']*'|[^\s"'])+/g;
const QUOTED = /"([^"]*)"|'([^']*)'/g;
const SHELL_OPERATORS = /[&|<>;`]/;

export function splitCommand(line: string): string[] {
  const bare = line.replaceAll(QUOTED, "");
  if (/["']/.test(bare)) throw new Error("has a quote that is never closed");
  if (SHELL_OPERATORS.test(bare)) throw new Error("must be one command, without shell operators such as && or |");
  const words = line.match(TOKEN) ?? [];
  if (words.length === 0) throw new Error("is empty");
  return words.map((word) => word.replaceAll(QUOTED, (_match, double?: string, single?: string) => double ?? single ?? ""));
}

/** npm and npx are .cmd files on Windows, which only a shell can start. Node can run the script behind them directly. */
function npmScript(name: string): string {
  const nodeFolder = path.dirname(process.execPath);
  const folders = [path.join(nodeFolder, "node_modules"), path.join(nodeFolder, "..", "lib", "node_modules")];
  const script = folders.map((folder) => path.join(folder, "npm", "bin", `${name}-cli.js`)).find((file) => existsSync(file));
  if (script === undefined) throw new Error(`${name} was not found beside Node.js in ${nodeFolder}.`);
  return script;
}

/** The program to start for a command line, and its arguments as a list. */
export function toProcess(line: string): { command: string; args: string[] } {
  const [name = "", ...args] = splitCommand(line);
  if (name === "node") return { command: process.execPath, args };
  if (name === "npm" || name === "npx") return { command: process.execPath, args: [npmScript(name), ...args] };
  return { command: name, args };
}
