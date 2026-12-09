"use client";

import { useActionState } from "react";

export type ActionResult = { error?: string } | undefined;

/**
 * A form that runs a server action and shows its error message, if any.
 * Server actions return { error } instead of throwing, so the message
 * reaches the user.
 */
export function ActionForm({
  action,
  children,
  className,
  label,
}: {
  action: (prev: ActionResult, formData: FormData) => Promise<ActionResult>;
  children: React.ReactNode;
  className?: string;
  label?: string;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  return (
    <form action={formAction} className={className} aria-label={label} aria-busy={pending}>
      {children}
      {state?.error && (
        <p className="error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
