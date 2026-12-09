import { askAssistant } from "@/lib/candidate-session";
import { candidateRoute } from "../handle";

export function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  return candidateRoute(req, params, (database, token, secret, body) => askAssistant(database, token, secret, body));
}
