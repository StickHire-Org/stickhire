import { z } from "zod";
import { MIN_KEY_BYTES } from "./pooling/key";

/**
 * Environment variables, checked once at start-up. A missing or malformed
 * value stops the app with a clear message instead of failing later.
 * Messages name the variable but never repeat its value.
 */
const schema = z.object({
  DATABASE_URL: z.url(),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  // The app's public address. Used for sign-in links and candidate links.
  AUTH_URL: z.url(),
  EMAIL_SERVER: z.url(),
  EMAIL_FROM: z.string().min(3),
  // Set to "staging" or "production" on deployed servers; unset (or empty) locally and in CI.
  DEPLOY_ENV: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["staging", "production"]).optional()),
});

export type Env = z.infer<typeof schema>;

/**
 * Extra rules for a deployed server (DEPLOY_ENV set), so it cannot start
 * in an unsafe configuration (ADR 011). Each returns a problem or null.
 */
const deployedRules: [string, (s: Record<string, string | undefined>) => boolean][] = [
  ["AUTH_URL must use https", (s) => (s.AUTH_URL ?? "").startsWith("https://")],
  [
    "DATABASE_URL must require a verified TLS connection (sslmode=verify-full)",
    (s) => /[?&]sslmode=verify-full(&|$)/.test(s.DATABASE_URL ?? ""),
  ],
  [
    "EMAIL_SERVER must use TLS (smtps://, or requireTLS=true)",
    (s) => (s.EMAIL_SERVER ?? "").startsWith("smtps://") || /[?&]requireTLS=true(&|$)/.test(s.EMAIL_SERVER ?? ""),
  ],
  ["TRUSTED_IP_HEADER must name the header the load balancer sets", (s) => !!s.TRUSTED_IP_HEADER],
  ["RATE_LIMIT_RELAXED is for local tests only", (s) => s.RATE_LIMIT_RELAXED !== "true"],
  ["CSP_MODE must be report-only or enforce", (s) => !s.CSP_MODE || ["report-only", "enforce"].includes(s.CSP_MODE)],
  ["HSTS_MAX_AGE must be a whole number of seconds", (s) => !s.HSTS_MAX_AGE || /^\d+$/.test(s.HSTS_MAX_AGE)],
  [
    `POOLING_KEY must be at least ${MIN_KEY_BYTES} bytes, base64, when POOLING_ENABLED is true`,
    (s) => s.POOLING_ENABLED !== "true" || Buffer.from(s.POOLING_KEY ?? "", "base64").length >= MIN_KEY_BYTES,
  ],
];

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source);
  const problems = result.success ? [] : result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  if (result.success && result.data.DEPLOY_ENV) {
    for (const [message, ok] of deployedRules) if (!ok(source)) problems.push(message);
  }
  if (problems.length || !result.success) throw new Error(`Invalid environment: ${problems.join("; ")}`);
  return result.data;
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
