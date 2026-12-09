import { DrizzleAdapter } from "@auth/drizzle-adapter";
import NextAuth from "next-auth";
import Nodemailer from "next-auth/providers/nodemailer";
import { withAgency, withoutAgency } from "@/db/agency-scope";
import { db } from "@/db/client";
import { authAccounts, authSessions, users, verificationTokens } from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import { env } from "@/lib/env";
import { findActiveUserByEmail } from "@/lib/team";

/**
 * Staff sign-in by email magic link (Auth.js). There are no passwords.
 *
 * - Only people already added by an agency admin (or StickHire staff
 *   created by script) can sign in. Nobody can sign themselves up.
 * - Sessions are stored in the database rather than in a signed cookie,
 *   so deactivating a user or changing their role signs them out at once.
 * - Links last 15 minutes and sessions 8 hours (a working day).
 *
 * The config is built inside a function so environment variables are read
 * when a request arrives, not when the app is built.
 */
export const { handlers, auth, signIn, signOut } = NextAuth(() => {
  const database = db();
  return {
    adapter: DrizzleAdapter(database, {
      usersTable: users,
      accountsTable: authAccounts,
      sessionsTable: authSessions,
      verificationTokensTable: verificationTokens,
    }),
    session: { strategy: "database", maxAge: 8 * 60 * 60, updateAge: 60 * 60 },
    providers: [
      Nodemailer({
        server: env().EMAIL_SERVER,
        from: env().EMAIL_FROM,
        maxAge: 15 * 60,
      }),
    ],
    pages: {
      signIn: "/signin",
      verifyRequest: "/signin/check-email",
      error: "/signin/error",
    },
    callbacks: {
      async signIn({ user, email }) {
        const known = user.email ? await findActiveUserByEmail(database, user.email) : null;
        if (known) return true;
        // Unknown or deactivated address. When a link is being requested,
        // show the same "check your email" page as for a real user, so the
        // form does not reveal who has an account. No email is sent.
        return email?.verificationRequest ? "/signin/check-email" : false;
      },
      session({ session, user }) {
        session.user.id = user.id;
        return session;
      },
    },
    events: {
      async signIn({ user }) {
        const known = user.email ? await findActiveUserByEmail(database, user.email) : null;
        if (!known) return;
        const entry = {
          actor: { kind: "user", userId: known.id, role: known.role },
          agencyId: known.agencyId,
          action: "auth.signed_in",
        } as const;
        if (known.agencyId) await withAgency(database, known.agencyId, (tx) => recordAudit(tx, entry));
        else await withoutAgency(database, (tx) => recordAudit(tx, entry));
      },
    },
  };
});
