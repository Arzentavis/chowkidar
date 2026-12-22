import type { Reason, Verdict } from "../types.ts";

/*
 * Folders such as test/ are protected, except for a few rules whose fix is always the same small edit. This check proves
 * that such a fix made that edit and nothing else: undoing the edit must give back the old file, line by line. A fix
 * can therefore not delete, skip, add or rewrite a test. Whatever cannot be proven is rejected.
 */

type EditKind = "number" | "sort" | "https" | "font";

/** The rules this file can check. */
const EDITS: Readonly<Record<string, EditKind>> = {
  // "Number static methods and properties should be preferred over global equivalents"
  "javascript:S7773": "number",
  "typescript:S7773": "number",
  // "Array.prototype.sort() and Array.prototype.toSorted() should use a compare function"
  "javascript:S2871": "sort",
  "typescript:S2871": "sort",
  // "Using clear-text protocols is security-sensitive"
  "javascript:S5332": "https",
  "typescript:S5332": "https",
  // "Font declarations should contain at least one generic font family"
  "css:S4649": "font"
};

export const MECHANICAL_RULES: readonly string[] = Object.keys(EDITS);

export interface FileTexts {
  file: string;
  /** Null when the file did not exist, is gone, or is too large to compare. */
  before: string | null;
  after: string | null;
}

export function mechanicalEdit(rule: string): EditKind | undefined {
  return EDITS[rule];
}

/**
 * In a test, a web address is only sample text. In shipped code a new protocol can break a connection, so this rule is
 * never fixed outside the mechanical paths.
 */
export function isOnlyForMechanicalPaths(rule: string): boolean {
  return EDITS[rule] === "https";
}

const KEEP_TESTS = "- Never delete, skip or rename a test, and never change an assertion or any text in quotes.";

/** What the fixer is told about the one edit it may make. */
const INSTRUCTIONS: Readonly<Record<EditKind, readonly string[]>> = {
  number: ["- The only edit allowed is to put `Number.` in front of parseInt, parseFloat, isNaN or NaN.", KEEP_TESTS],
  sort: [
    "- The only edit allowed is to give sort() a compare function on the same line: (a, b) => a.localeCompare(b) for text, (a, b) => a - b for numbers.",
    KEEP_TESTS
  ],
  https: [
    "- The only edit allowed is to change http:// to https:// in the address on that line, and in every other place in the same test that has exactly the same address, so that what goes in and what is expected still match.",
    "- Keep upper and lower case as they are: HTTP:// becomes HTTPS://.",
    "- Never delete, skip or rename a test, and change nothing else in an assertion or in quotes."
  ],
  font: [
    "- The only edit allowed is to add a comma and a generic family to the end of the font list on that line: sans-serif, serif or monospace, whichever fits the fonts already there.",
    KEEP_TESTS
  ]
};

export function describeEdit(kind: EditKind): readonly string[] {
  return INSTRUCTIONS[kind];
}

const NUMBER = /(?<![\w$.])Number\.(parseInt|parseFloat|isNaN|NaN)\b/g;
const IS_NAN = /(?<![\w$.])Number\.isNaN\b/g;

// Only ascending comparisons of the two parameters, in this order. Anything cleverer is not mechanical.
const NAMES = String.raw`\(\s*(\w+)\s*,\s*(?!\2\b)(\w+)\s*\)`;
const ORDER = String.raw`(?:\2\.localeCompare\(\s*\3\s*\)|\2\s*-\s*\3)`;
const SORT_CALL = String.raw`\.(sort|toSorted)\(\s*`;
const ARROW_SORT = new RegExp(String.raw`${SORT_CALL}${NAMES}\s*=>\s*${ORDER}\s*\)`, "g");
const FUNCTION_SORT = new RegExp(String.raw`${SORT_CALL}function\s*${NAMES}\s*\{\s*return\s+${ORDER}\s*;?\s*\}\s*\)`, "g");

const HTTPS = /\b(http)s(?=:\/\/)/gi;
const HTTP_ADDRESS = /\bhttp:\/\/[^\s'"`]*/gi;

/** A font declaration that ends in a generic family. */
const GENERIC_FONT = /(\bfont(?:-family)?:[^;{}]*[^\s,;{}]), ?(?:sans-serif|serif|monospace)(?=[;}]|$)/g;

function undo(kind: EditKind, code: string): string {
  switch (kind) {
    case "number":
      return code.replaceAll(NUMBER, "$1");
    case "sort":
      return code.replaceAll(ARROW_SORT, ".$1()").replaceAll(FUNCTION_SORT, ".$1()");
    case "https":
      return code.replaceAll(HTTPS, "$1");
    case "font":
      return code.replaceAll(GENERIC_FONT, "$1");
  }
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

const TEST_START = /^\s*(?:it|test|describe)[.(]/;

/** Is an address that changed on this line still there, unchanged, elsewhere in the same test? Then input and expectation differ. */
function leavesAddressBehind(before: readonly string[], after: readonly string[], index: number): boolean {
  const addresses = (line: string): string[] => [...line.matchAll(HTTP_ADDRESS)].map(([text]) => text);
  let first = index;
  while (first > 0 && !TEST_START.test(before[first] ?? "")) first -= 1;
  let end = index + 1;
  while (end < after.length && !TEST_START.test(before[end] ?? "")) end += 1;
  const left = new Set(after.slice(first, end).flatMap(addresses));
  return addresses(before[index] ?? "").some((address) => left.has(address));
}

function problemWithLine(kind: EditKind, before: readonly string[], after: readonly string[], index: number): string | null {
  const oldLine = before[index] ?? "";
  const newLine = after[index] ?? "";
  // For an address the edit is inside the quotes, so there the text has to be the same once the edit is undone.
  const quoted = (line: string): string => literals(kind === "https" ? undo(kind, line) : line);
  if (isInTemplate(before, index) || quoted(oldLine) !== quoted(newLine)) return "changes text in quotes";
  if (undo(kind, oldLine) !== undo(kind, newLine)) return "does more than the rule asks for";
  // Undoing makes text shorter, so a line that did not grow lost an edit that was there before.
  if (newLine.length <= oldLine.length) return "does more than the rule asks for";
  if (kind === "https" && leavesAddressBehind(before, after, index)) return "changes an address in only one place of a test";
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
    const problem = newLine === oldLines[index] ? null : problemWithLine(kind, oldLines, newLines, index);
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
