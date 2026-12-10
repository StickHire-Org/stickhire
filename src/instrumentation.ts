import type { Instrumentation } from "next";

/**
 * Runs once when the server starts. On a deployed server (DEPLOY_ENV set)
 * the environment is checked now, so a server with an unsafe configuration
 * never starts serving (ADR 011). Locally and in CI it stays lazy.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.DEPLOY_ENV) {
    const { env } = await import("./lib/env");
    env();
  }
}

/**
 * Server errors, logged without personal data: the route pattern (never
 * the address, which can hold a link token), and the error's redacted
 * name and message.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logError } = await import("./lib/log");
  logError("request.failed", err, { route: context.routePath, routeType: context.routeType });
};
