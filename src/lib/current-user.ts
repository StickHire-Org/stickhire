import type { UserRole } from "@/db/schema";

/** The signed-in staff member, as every server-side check sees them. */
export interface CurrentUser {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  /** Null only for StickHire staff. */
  agencyId: string | null;
}
