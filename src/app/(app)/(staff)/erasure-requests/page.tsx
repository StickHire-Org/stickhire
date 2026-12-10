import { db } from "@/db/client";
import { erasureOverview } from "@/lib/erasure";
import { formatDateTime, formatDay } from "@/lib/london";
import { requireUser } from "@/lib/session";
import { ErasureTable } from "../erasure/erasure-table";

/**
 * For StickHire staff: every erasure request, to check each is carried out
 * in time. IDs and dates only: no agency, no candidate reference.
 */
export default async function ErasureRequestsPage() {
  const user = await requireUser("erasure.overview");
  const rows = await erasureOverview(db(), user);
  return (
    <main>
      <h1>Erasure requests</h1>
      <p>Every agency&apos;s requests, as IDs and dates only. Each must be carried out by its due date.</p>
      <ErasureTable
        rows={rows.map((r) => ({
          id: r.id,
          requested: formatDateTime(r.requestedAt),
          dueBy: formatDay(r.dueBy),
          erased: r.erasedAt ? formatDateTime(r.erasedAt) : null,
          result: r.result,
        }))}
      />
    </main>
  );
}
