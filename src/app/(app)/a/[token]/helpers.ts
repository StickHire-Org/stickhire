/**
 * Pure helpers for the candidate workspace, kept apart from the React code
 * so they can be unit tested.
 */

/**
 * The category of a key: letter, digit, symbol, delete, enter or other.
 * The key itself is read only here in the browser and is never stored or sent.
 */
export function keyCategory(key: string): string {
  if (key.length === 1) return /[a-z]/i.test(key) ? "letter" : /\d/.test(key) ? "digit" : "symbol";
  return key === "Backspace" || key === "Delete" ? "delete" : key === "Enter" ? "enter" : "other";
}

export { splitReply } from "@/lib/assistant/split-reply";

/** Remaining time as m:ss. */
export function formatRemaining(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
