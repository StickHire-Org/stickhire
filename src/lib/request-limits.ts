import { headers } from "next/headers";
import { db } from "@/db/client";
import { allowAll, type Bucket, clientIp } from "./rate-limit";

/**
 * Rate limits for the current request: the IP bucket (from the trusted
 * proxy header) plus any other keys, such as an email address or a link
 * token. True when the request may go ahead.
 */
export async function allowRequest(ipBucket: Bucket, others: [Bucket, string][] = []): Promise<boolean> {
  const ip = clientIp(await headers());
  return allowAll(db(), [[ipBucket, ip], ...others]);
}
