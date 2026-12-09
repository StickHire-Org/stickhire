import { getRun } from "@/lib/candidate-session";
import { candidateRoute } from "../../handle";

export async function GET(req: Request, { params }: { params: Promise<{ token: string; runId: string }> }) {
  const { runId } = await params;
  return candidateRoute(req, params, (database, token, secret) => getRun(database, token, secret, runId));
}
