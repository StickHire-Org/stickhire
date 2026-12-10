"use client";

import { useActionState } from "react";
import type { OutcomeReason, OutcomeResult } from "@/db/schema";
import type { LinkResult } from "./actions";

/**
 * Three buttons, one per answer. The answer is sent only when a button is
 * pressed; a reason is needed for "Left" and "Rebate".
 */
export function AnswerForm({
  action,
  results,
  reasons,
}: {
  action: (prev: LinkResult, formData: FormData) => Promise<LinkResult>;
  results: { value: OutcomeResult; label: string }[];
  reasons: { value: OutcomeReason; label: string }[];
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  if (state?.done) {
    return (
      <p className="status" role="status">
        Thank you. The outcome is recorded. To change it, sign in to StickHire.
      </p>
    );
  }
  return (
    <form action={formAction} aria-label="Record the outcome" aria-busy={pending}>
      <label htmlFor="reason">If the person left: the main reason</label>
      <select id="reason" name="reason" defaultValue="">
        <option value="">Not needed for &quot;Stayed&quot;</option>
        {reasons.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
      <p className="inline">
        {results.map((r) => (
          <button key={r.value} type="submit" name="result" value={r.value} disabled={pending}>
            {r.label}
          </button>
        ))}
      </p>
      {state?.error && (
        <p className="error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
