import { z } from "zod";

/**
 * Environment variables, checked once at start-up. A missing or malformed
 * value stops the app with a clear message instead of failing later.
 */
const schema = z.object({
  DATABASE_URL: z.url(),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  // The app's public address. Used for sign-in links and candidate links.
  AUTH_URL: z.url(),
  EMAIL_SERVER: z.url(),
  EMAIL_FROM: z.string().min(3),
});

export type Env = z.infer<typeof schema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${problems}`);
  }
  return result.data;
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
