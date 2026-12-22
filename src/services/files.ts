import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import path from "node:path";

const RENAME_ATTEMPTS = 10;
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);

function isBusy(error: unknown): boolean {
  return BUSY.has((error as NodeJS.ErrnoException).code ?? "");
}

/** Repeats a file operation while another program holds the file, for about ten seconds at most. */
export async function retryBusy<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= RENAME_ATTEMPTS || !isBusy(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
    }
  }
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Writes JSON so a kill at any moment leaves either the old file or the new one, never half of one.
 * On Windows a virus scanner can hold the old file open for a moment, so a busy rename is tried again.
 */
export function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  const handle = openSync(temporary, "w");
  try {
    writeSync(handle, `${JSON.stringify(value, null, 2)}\n`);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(temporary, file);
      return;
    } catch (error) {
      if (attempt >= RENAME_ATTEMPTS || !isBusy(error)) throw error;
      pause(20 * attempt);
    }
  }
}

/** Returns undefined only when the file does not exist. A damaged file throws, so saved work is never silently ignored. */
export function readJson<T>(file: string): T | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return JSON.parse(text) as T;
}
