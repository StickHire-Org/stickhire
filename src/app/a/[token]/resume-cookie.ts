import { createHash } from "node:crypto";

/**
 * The resume secret lives in a cookie named after the link, so a browser
 * can hold secrets for more than one link. The name uses a hash of the
 * token, never the token itself.
 *
 * - httpOnly: page scripts cannot read it.
 * - sameSite lax: sent when the candidate clicks the link again from their
 *   email, but not on cross-site requests such as form posts.
 * - path /a/: sent only to candidate pages.
 */
export function resumeCookieName(token: string): string {
  return `sh_r_${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
}

export const resumeCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/a/",
  maxAge: 24 * 60 * 60,
};
