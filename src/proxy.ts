import { type NextRequest, NextResponse } from "next/server";
import { buildCsp, cspMode, headerName, hstsHeader, MARKETING_PATHS, REPORT_PATH } from "@/lib/security/csp";

/**
 * Adds the Content-Security-Policy and HSTS headers to every page
 * (ADR 011). App pages get a per-request nonce; Next.js reads it from the
 * request's CSP header and puts it on its own scripts and styles.
 */
export function proxy(request: NextRequest) {
  const dev = process.env.NODE_ENV === "development";
  const https = (process.env.AUTH_URL ?? "").startsWith("https://");
  const marketing = MARKETING_PATHS.has(request.nextUrl.pathname);
  const nonce = marketing ? null : Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = buildCsp({ nonce, dev, https });

  const requestHeaders = new Headers(request.headers);
  // Next.js takes the nonce from this request header, in either mode.
  requestHeaders.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(headerName(cspMode()), policy);
  response.headers.set("Reporting-Endpoints", `csp="${REPORT_PATH}"`);
  if (https) response.headers.set("Strict-Transport-Security", hstsHeader());
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: not API routes, Next.js assets or files with an extension.
      source: "/((?!api|_next/static|_next/image|.*\\.[a-z0-9]+$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
