import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Makes sure only one Chowkidar works at a time. A lock left by a killed process is taken over. Returns the release function. */
export function takeLock(runsDir: string): () => void {
  mkdirSync(runsDir, { recursive: true });
  const file = path.join(runsDir, "chowkidar.lock");
  for (let attempt = 1; ; attempt += 1) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      return () => rmSync(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 1) throw error;
      const holder = Number(readFileSync(file, "utf8"));
      if (Number.isInteger(holder) && holder > 0 && isAlive(holder)) {
        throw new Error(`Chowkidar is already running as process ${holder}. If it is not, delete ${file}.`, { cause: error });
      }
      rmSync(file, { force: true });
    }
  }
}
