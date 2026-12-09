import type { ActionResult } from "@/components/action-form";
import { AppError } from "@/lib/errors";

/**
 * Runs a server action body. A known error becomes a message for the
 * form; anything else is rethrown so it is logged and shows the error page.
 */
export async function runAction(fn: () => Promise<ActionResult | void>): Promise<ActionResult> {
  try {
    return (await fn()) ?? {};
  } catch (err) {
    if (err instanceof AppError) return { error: err.message };
    throw err;
  }
}
