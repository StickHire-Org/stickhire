/**
 * Splits an assistant reply into text and fenced code blocks. Used by the
 * workspace (to offer "Insert") and by the scoring rules (to find which
 * suggestions were inserted), so both read replies the same way.
 */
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
