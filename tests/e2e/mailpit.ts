/** Reads magic links from Mailpit, the local mail catcher. */
const MAILPIT = process.env.MAILPIT_URL ?? "http://localhost:8025";

interface MailpitSearch {
  messages: { ID: string; Created: string }[];
}

/** Waits for the newest email to `to` sent after `since` and returns its sign-in link. */
export async function waitForSignInLink(to: string, since: Date, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const { messages } = (await res.json()) as MailpitSearch;
    const fresh = messages.find((m) => new Date(m.Created) >= since);
    if (fresh) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${fresh.ID}`)).json()) as { Text: string };
      const link = msg.Text.match(/https?:\/\/\S+\/api\/auth\/callback\/nodemailer\S+/)?.[0];
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No sign-in email for ${to}`);
}

/** Number of emails Mailpit has received for `to` since `since`. */
export async function countEmails(to: string, since: Date): Promise<number> {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  const { messages } = (await res.json()) as MailpitSearch;
  return messages.filter((m) => new Date(m.Created) >= since).length;
}

/** Waits for an outcome email to `to` that mentions `candidateRef`, and returns its link. */
export async function waitForOutcomeLink(to: string, candidateRef: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}" subject:"Did the placement last?"`)}`);
    const { messages } = (await res.json()) as MailpitSearch;
    for (const m of messages) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { Text: string };
      const link = msg.Text.match(/https?:\/\/\S+\/o\/[\w-]+/)?.[0];
      if (link && msg.Text.includes(candidateRef)) return link;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No outcome email for ${candidateRef}`);
}
