import { readdirSync, realpathSync } from "node:fs";
import path from "node:path";

/*
 * Every path that comes from the command line, the config file or saved state goes through here before it is used.
 */

/** The real location of a path, with links followed. Parts that do not exist yet are kept as they are. */
function realLocation(full: string): string {
  try {
    return realpathSync.native(full);
  } catch (error) {
    const parent = path.dirname(full);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === full) throw error;
    return path.join(realLocation(parent), path.basename(full));
  }
}

function locate(root: string, candidate: string, what: string): { base: string; full: string } {
  if (/\p{Cc}/u.test(candidate)) throw new Error(`${what} contains control characters.`);
  const base = realLocation(path.resolve(root));
  return { base, full: realLocation(path.resolve(base, candidate)) };
}

function isBelow(base: string, full: string): boolean {
  return full.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

/** Returns the normalised path if it is really below the root. It throws for "..", for other drives and for links that lead out. */
export function resolveInside(root: string, candidate: string, what: string): string {
  const { base, full } = locate(root, candidate, what);
  if (!isBelow(base, full)) throw new Error(`${what} must be inside ${base}.`);
  return full;
}

/** Like resolveInside, but the root itself is allowed too. */
export function resolveWithin(root: string, candidate: string, what: string): string {
  const { base, full } = locate(root, candidate, what);
  if (full !== base && !isBelow(base, full)) throw new Error(`${what} must be inside ${base}.`);
  return full;
}

/** Finds a file directly in a folder. The path returned is built from the folder's own listing, never from the request. */
export function pickFile(folder: string, request: string, what: string): string {
  const base = realLocation(path.resolve(folder));
  const wanted = resolveInside(base, request, what);
  const name = readdirSync(base).find((entry) => path.join(base, entry) === wanted);
  if (name === undefined) throw new Error(`${what} must be a file directly in ${base}.`);
  return path.join(base, name);
}
