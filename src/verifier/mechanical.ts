import type { Reason, Verdict } from "../types.ts";

/*
 * Folders such as test/ are protected, except for a few rules whose fix is always the same small edit. This check proves
 * that such a fix made that edit and nothing else: undoing the edit must give back the old file, line by line. A fix
 * can therefore not delete, skip, add or rewrite a test. Whatever cannot be proven is rejected.
 */

type EditKind = "number" | "sort";

/** The rules this file can check, by their number. */
const EDITS: Readonly<Record<string, EditKind>> = {
  // "Number static methods and properties should be preferred over global equivalents"
  S7773: "number",
  // "Array.prototype.sort() and Array.prototype.toSorted() should use a compare function"
  S2871: "sort"
};

export interface FileTexts {
  file: string;
  /** Null when the file did not exist, is gone, or is too large to compare. */
  before: string | null;
  after: string | null;
}

export function mechanicalEdit(rule: string): EditKind | undefined {
  const [language = "", id = ""] = rule.split(":");
  return language === "javascript" || language === "typescript" ? EDITS[id] : undefined;
}

/** What the fixer is told about the one edit it may make. */
export function describeEdit(kind: EditKind): string {
  return kind === "number"
    ? "put `Number.` in front of parseInt, parseFloat, isNaN or NaN"
    : "give sort() a compare function on the same line: (a, b) => a.localeCompare(b) for text, (a, b) => a - b for numbers";
}

const NUMBER = /(?<![\w$.])Number\.(parseInt|parseFloat|isNaN|NaN)\b/g;
const IS_NAN = /(?<![\w$.])Number\.isNaN\b/g;

// Only ascending comparisons of the two parameters, in this order. Anything cleverer is not mechanical.
const NAMES = String.raw`\(\s*(\w+)\s*,\s*(?!\2\b)(\w+)\s*\)`;
const ORDER = String.raw`(?:\2\.localeCompare\(\s*\3\s*\)|\2\s*-\s*\3)`;
const SORT_CALL = String.raw`\.(sort|toSorted)\(\s*`;
const ARROW_SORT = new RegExp(String.raw`${SORT_CALL}${NAMES}\s*=>\s*${ORDER}\s*\)`, "g");
const FUNCTION_SORT = new RegExp(String.raw`${SORT_CALL}function\s*${NAMES}\s*\{\s*return\s+${ORDER}\s*;?\s*\}\s*\)`, "g");

function undo(kind: EditKind, code: string): string {
  if (kind === "number") return code.replaceAll(NUMBER, "$1");
  return code.replaceAll(ARROW_SORT, ".$1()").replaceAll(FUNCTION_SORT, ".$1()");
}

function count(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

/** Text in quotes and regular expressions. A change in there is a change to data, even if it looks like code. */
const IN_QUOTES = ['"', "'", "`"].map((quote) => String.raw`${quote}(?:\\.|[^${quote}\\])*${quote}`);
const IN_SLASHES = String.raw`/(?![*/])(?:\\.|[^/\\])+/`;
const LITERAL = new RegExp([...IN_QUOTES, IN_SLASHES].join("|"), "g");

function literals(line: string): string {
  return [...line.matchAll(LITERAL)].map(([text]) => text).join("\n");
}

const ASSERTION = /\b(?:assert|expect)\b|\.should\b/;
const GOES_ON = /(?:[(,[+\-?:=&|]|=>)$/;

/** Is this line part of an assertion, or of a statement over several lines that holds one? */
function isInAssertion(lines: readonly string[], index: number): boolean {
  const line = (at: number): string => lines[at]?.trim() ?? "";
  let first = index;
  while (first > 0 && (line(first).startsWith(".") || GOES_ON.test(line(first - 1)))) first -= 1;
  let last = index;
  while (last + 1 < lines.length && (line(last + 1).startsWith(".") || GOES_ON.test(line(last)))) last += 1;
  return lines.slice(first, last + 1).some((text) => ASSERTION.test(text));
}

/** Inside a template string that began on an earlier line, everything is data. */
function isInTemplate(lines: readonly string[], index: number): boolean {
  return count(lines.slice(0, index).join("\n"), /(?<!\\)`/g) % 2 === 1;
}

function problemWithLine(kind: EditKind, before: readonly string[], index: number, newLine: string): string | null {
  const oldLine = before[index] ?? "";
  if (isInTemplate(before, index) || literals(oldLine) !== literals(newLine)) return "changes text in quotes";
  if (undo(kind, oldLine) !== undo(kind, newLine)) return "does more than the rule asks for";
  // Undoing makes text shorter, so a line that did not grow lost an edit that was there before.
  if (newLine.length <= oldLine.length) return "does more than the rule asks for";
  // parseInt, parseFloat and NaN are the very same values under Number. isNaN and an explicit order are not.
  const mayDiffer = kind === "sort" || count(oldLine, IS_NAN) !== count(newLine, IS_NAN);
  return mayDiffer && isInAssertion(before, index) ? "could change what an assertion checks" : null;
}

function problemsIn(kind: EditKind, { file, before, after }: FileTexts): string[] {
  if (before === null || after === null) return [`${file} was added, deleted or could not be compared`];
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  if (oldLines.length !== newLines.length) return [`${file} has lines added or removed`];
  return newLines.flatMap((newLine, index) => {
    const problem = newLine === oldLines[index] ? null : problemWithLine(kind, oldLines, index, newLine);
    return problem === null ? [] : [`${file}:${index + 1} ${problem}`];
  });
}

/** Did a fix in protected folders make only the edit that its rule names? */
export function checkMechanicalEdits(rule: string, texts: readonly FileTexts[]): Verdict {
  const kind = mechanicalEdit(rule);
  const problems = kind === undefined ? [`${rule} is not a mechanical rule`] : texts.flatMap((item) => problemsIn(kind, item));
  const reasons: Reason[] = problems.map((text) => ({ text: `Not allowed in a protected folder: ${text}`, retryable: false }));
  return { pass: reasons.length === 0, reasons };
}
