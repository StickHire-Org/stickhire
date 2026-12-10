import { db } from "@/db/client";
import { londonToday } from "@/lib/london";
import { listPlacements } from "@/lib/outcomes";
import { requireUser } from "@/lib/session";
import { OutcomeDefinitions } from "./definitions";
import { PlacementCard } from "./placement-card";

/** Every placement in the agency, its outcomes, and how many outcome emails have been answered. */
export default async function OutcomesPage() {
  const user = await requireUser("outcomes.record");
  const { placements, reportsGiven } = await listPlacements(db(), user);
  const today = londonToday();

  return (
    <main>
      <h1>Placement outcomes</h1>
      <p>
        Record a placement from the candidate&apos;s report. StickHire then emails the recruiter who recorded it at the end of
        the rebate window (and after 30 days, if the agency asks for that) with one question: did the hire stay? Outcomes do
        not change any score.
      </p>
      <p className="status" data-testid="reports-given">
        Reports given:{" "}
        {reportsGiven.requested === 0
          ? "no outcome emails sent yet"
          : `${reportsGiven.given} of ${reportsGiven.requested} requested (${Math.round((reportsGiven.given / reportsGiven.requested) * 100)}%)`}
      </p>
      <OutcomeDefinitions />
      <h2>Placements</h2>
      {placements.length === 0 ? (
        <p>No placements recorded yet.</p>
      ) : (
        placements.map((p) => <PlacementCard key={p.id} p={p} today={today} canRecord />)
      )}
    </main>
  );
}
