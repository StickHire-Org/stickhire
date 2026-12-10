import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/db/client";
import type { Db } from "@/db/client";
import type { CandidateResult } from "@/lib/candidate-session";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { allowRequest } from "@/lib/request-limits";
import { resumeCookieName } from "../resume-cookie";

const MAX_BODY_BYTES = 256 * 1024;

type Handler<T> = (database: Db, token: string, secret: string | null, body: unknown) => Promise<CandidateResult<T>>;

/**
 * Shared wrapper for the candidate workspace API.
 *
 * - Refuses requests from another site (Origin check), on top of the
 *   resume cookie being SameSite=Lax.
 * - Caps the body size before parsing it.
 * - 401 if the link or resume secret is wrong, 409 if the session has
 *   ended, 400 with a message for invalid input, otherwise the result.
 */
export async function candidateRoute<T>(
  req: Request,
  params: Promise<{ token: string }>,
  handler: Handler<T>,
): Promise<NextResponse> {
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(env().AUTH_URL).origin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { token } = await params;
  if (!(await allowRequest("candidateApiIp", [["candidateApiToken", token]]))) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  const secret = (await cookies()).get(resumeCookieName(token))?.value ?? null;

  let body: unknown = null;
  if (req.method === "POST") {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return NextResponse.json({ error: "Too large" }, { status: 413 });
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
  }

  try {
    const result = await handler(db(), token, secret, body);
    if (!result.ok) {
      return result.reason === "ended"
        ? NextResponse.json({ ended: true }, { status: 409 })
        : NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    return NextResponse.json(result.value ?? {});
  } catch (err) {
    if (err instanceof AppError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}
