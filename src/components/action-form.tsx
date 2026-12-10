"use client";

import { startTransition, useActionState, useEffect, useId, useRef } from "react";
import { formatDateTime } from "@/lib/london";

/** A candidate link, shown to the recruiter once, straight after it is issued. */
export interface IssuedLinkView {
  url: string;
  candidateRef: string;
  expiresAt: string;
}

export type ActionResult = { error?: string; issued?: IssuedLinkView } | undefined;

/**
 * A form that runs a server action and shows its error message, or the
 * link it issued. Server actions return { error } instead of throwing, so
 * the message reaches the user.
 *
 * React clears a form after its action runs. That would wipe everything
 * the user typed whenever validation fails, so with JavaScript on, the
 * submit is sent through a transition instead and the fields keep their
 * values. After a successful submit the form is cleared. Without
 * JavaScript the plain form action still works.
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
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state && !state.error) formRef.current?.reset();
  }, [state]);
  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => formAction(data));
      }}
      className={className}
      aria-label={label}
      aria-busy={pending}
    >
      {children}
      {state?.error && (
        <p className="error" role="alert">
          {state.error}
        </p>
      )}
      {state?.issued && <IssuedLink issued={state.issued} />}
    </form>
  );
}

function IssuedLink({ issued }: { issued: IssuedLinkView }) {
  // Unique per form: a page can show more than one issued link.
  const inputId = useId();
  return (
    <div className="issued" role="status">
      <p>
        <strong>Copy this link now. It will not be shown again.</strong> Send it to the candidate yourself, and record
        the candidate reference against them in your own system.
      </p>
      <label htmlFor={inputId}>Candidate link</label>
      <input id={inputId} readOnly value={issued.url} className="wide" onFocus={(e) => e.currentTarget.select()} />
      <p>
        Candidate reference: <code data-testid="candidate-ref">{issued.candidateRef}</code>
        <br />
        Link expires: {formatDateTime(new Date(issued.expiresAt))}
      </p>
    </div>
  );
}
