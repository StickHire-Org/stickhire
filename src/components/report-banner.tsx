import { ONLY_HIRED_NOTE } from "@/lib/outcome-wording";

/**
 * Shown at the top of every report. The scoring rules are a prototype and
 * have not been validated, and every hiring decision is a person's.
 */
export function ReportBanner() {
  return (
    <div className="report-banner" role="note" aria-label="About these results">
      <p className="report-banner-title">Prototype rules, not validated. A person makes the decision.</p>
      <p>
        These numbers come from fixed, published rules (see the rules version below), not from a trained model. They have not
        been checked against hiring outcomes. Flags never lower a score. Use this report as one input to your own judgement.
      </p>
      <p>{ONLY_HIRED_NOTE}</p>
    </div>
  );
}
