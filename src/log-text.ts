import { redact } from "./redact.ts";

/** Control characters, invisible formatting and special line breaks. They can forge log lines or drive a terminal. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

function visible(character: string): string {
  if (character === "\n") return character;
  return character === "\t" ? " " : "";
}

/** Text from outside, made safe to store: only plain line breaks are left, and secrets are masked. */
export function cleanText(text: string): string {
  // Masking comes last, so a secret that was split by an invisible character is still recognised.
  return redact(text.replaceAll(/\r\n?|[\u0085\u2028\u2029]/g, "\n").replaceAll(INVISIBLE, visible));
}

/** The same, as one line. Everything Chowkidar logs goes through this, so one event can never look like two. */
export function logLine(text: string): string {
  return cleanText(text).trim().replaceAll(/[\r\n]+/g, " | ").replaceAll(/ {2,}/g, " ");
}
