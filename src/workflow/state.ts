import type { IssueState, Reason } from "../types.ts";

export function reject(state: IssueState, step: string, reasons: Reason[]): IssueState {
  return { ...state, rejection: { step, reasons } };
}

/** Returns a value an earlier step must have saved. A gap here is a bug, so it stops the run instead of guessing. */
export function must<T>(value: T | null | undefined, name: string): T {
  if (value === null || value === undefined) throw new Error(`The saved state has no ${name}.`);
  return value;
}
