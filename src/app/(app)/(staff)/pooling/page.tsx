import { revalidatePath } from "next/cache";
import { ActionForm, type ActionResult } from "@/components/action-form";
import { db } from "@/db/client";
import { formatDateTime } from "@/lib/london";
import { BAND_LABELS } from "@/lib/pooling/bands";
import { poolingEnabled, poolingKey } from "@/lib/pooling/key";
import { type BandRow, getPooledReport } from "@/lib/pooling/report";
import { changePoolingSettings, poolingSettingsHistory } from "@/lib/pooling/settings";
import { requireUser } from "@/lib/session";
import { runAction } from "../run-action";

async function saveSettings(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  "use server";
  const actor = await requireUser("pooling.manage");
  return runAction(async () => {
    await changePoolingSettings(db(), actor, Object.fromEntries(formData));
    revalidatePath("/pooling");
  });
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

function BandTable({ caption, rows }: { caption: string; rows: BandRow[] }) {
  return (
    <table>
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Band</th>
          <th scope="col">Placements</th>
          <th scope="col">Stayed</th>
          <th scope="col">95% interval</th>
          <th scope="col">Left for another offer</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) =>
          r.status === "too_few" ? (
            <tr key={r.band}>
              <th scope="row">{BAND_LABELS[r.band as keyof typeof BAND_LABELS]}</th>
              <td colSpan={4}>Too few to say</td>
            </tr>
          ) : (
            <tr key={r.band}>
              <th scope="row">{BAND_LABELS[r.band as keyof typeof BAND_LABELS]}</th>
              <td>{r.placements}</td>
              <td>{pct(r.stayRate)}</td>
              <td>
                {pct(r.interval[0])} to {pct(r.interval[1])}
              </td>
              <td>{r.leftForOtherOffer}</td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

/**
 * For StickHire staff: the pooled report and the pooling settings
 * (ADR 010). Agencies do not see this until after a data protection review.
 */
export default async function PoolingPage() {
  const user = await requireUser("pooling.report");
  const history = await poolingSettingsHistory(db(), user);
  const current = history[0]!.settings;
  const report = poolingEnabled() ? await getPooledReport(db(), user, poolingKey()) : null;

  return (
    <main>
      <h1>Pooled calibration report</h1>
      <p>
        Prototype rules, not validated. This shows how often placed candidates stayed through the rebate window, by score
        band, across agencies. Only people who were hired ever have an outcome, so it says nothing about the people who
        were not. A person makes every hiring decision.
      </p>
      <p>
        The pooled records are pseudonymous: each holds score bands, the outcome and any reason, and a keyed code for the
        agency. No names, candidate references, sessions or dates.
      </p>

      {report === null ? (
        <p data-testid="pooling-off">Pooling is switched off (POOLING_ENABLED is not set), so nothing is copied or shown.</p>
      ) : report.status === "not_enough" ? (
        <p data-testid="pooling-not-enough">
          Not enough data to show anything yet. The report needs at least {report.settings.minAgencies} agencies with
          reports given of {report.settings.minReportsGivenPercent}% or more, and at least{" "}
          {report.settings.minPlacements} placements between them.
        </p>
      ) : (
        <>
          <BandTable caption="Stay rate by work score band" rows={report.work} />
          <BandTable caption="Stay rate by AI-collaboration score band" rows={report.ai} />
        </>
      )}

      <h2>Settings</h2>
      <p>
        Every threshold is here. A change is recorded with who made it and why. Values can be made stricter, never looser
        than the approved minimums.
      </p>
      <ActionForm action={saveSettings} label="Pooling settings">
        <label htmlFor="minAgencies">Minimum agencies in the pool</label>
        <input id="minAgencies" name="minAgencies" type="number" min={5} required defaultValue={current.minAgencies} />
        <label htmlFor="minPlacements">Minimum placements in the pool</label>
        <input id="minPlacements" name="minPlacements" type="number" min={30} required defaultValue={current.minPlacements} />
        <label htmlFor="minPerBand">Minimum placements per band (below this: &quot;too few to say&quot;)</label>
        <input id="minPerBand" name="minPerBand" type="number" min={5} required defaultValue={current.minPerBand} />
        <label htmlFor="minReportsGivenPercent">Minimum reports given for an agency to be included (%)</label>
        <input
          id="minReportsGivenPercent"
          name="minReportsGivenPercent"
          type="number"
          min={70}
          max={100}
          required
          defaultValue={current.minReportsGivenPercent}
        />
        <label htmlFor="maxAgencySharePercent">Largest share of a band from one agency (%)</label>
        <input
          id="maxAgencySharePercent"
          name="maxAgencySharePercent"
          type="number"
          min={1}
          max={40}
          required
          defaultValue={current.maxAgencySharePercent}
        />
        <label htmlFor="copyAfterDays">Days after the final outcome before a placement is copied</label>
        <input id="copyAfterDays" name="copyAfterDays" type="number" min={30} max={365} required defaultValue={current.copyAfterDays} />
        <label htmlFor="reason">Reason for the change</label>
        <input id="reason" name="reason" required maxLength={300} />
        <p>
          <button type="submit">Save settings</button>
        </p>
      </ActionForm>

      <h2>Changes</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Who</th>
            <th scope="col">Agencies</th>
            <th scope="col">Placements</th>
            <th scope="col">Per band</th>
            <th scope="col">Reports given</th>
            <th scope="col">Agency share</th>
            <th scope="col">Copy after</th>
            <th scope="col">Reason</th>
          </tr>
        </thead>
        <tbody>
          {history.map(({ settings: s, changedBy }) => (
            <tr key={s.id}>
              <td>{formatDateTime(s.createdAt)}</td>
              <td>{changedBy ?? "Migration"}</td>
              <td>{s.minAgencies}</td>
              <td>{s.minPlacements}</td>
              <td>{s.minPerBand}</td>
              <td>{s.minReportsGivenPercent}%</td>
              <td>{s.maxAgencySharePercent}%</td>
              <td>{s.copyAfterDays} days</td>
              <td>{s.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
