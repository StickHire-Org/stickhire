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

/** Splits an assistant reply into text and fenced code blocks, so code can be inserted. */
export function splitReply(reply: string): { kind: "text" | "code"; content: string }[] {
  const parts: { kind: "text" | "code"; content: string }[] = [];
  const re = /```[a-z]*\n([\s\S]*?)```/g;
  let last = 0;
  for (let m = re.exec(reply); m; m = re.exec(reply)) {
    if (m.index > last) parts.push({ kind: "text", content: reply.slice(last, m.index) });
    parts.push({ kind: "code", content: m[1] ?? "" });
    last = m.index + m[0].length;
  }
  if (last < reply.length) parts.push({ kind: "text", content: reply.slice(last) });
  return parts;
}

/** Remaining time as m:ss. */
export function formatRemaining(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
