import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import type { CurrentUser } from "./current-user";
import { can, type Permission } from "./permissions";

/**
 * Returns the signed-in user, read fresh from the database, or sends the
 * visitor to the sign-in page. With a permission, sends users who lack it
 * to /no-access. Every staff page and server action starts with this.
 */
export async function requireUser(permission?: Permission): Promise<CurrentUser> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) redirect("/signin");

  const [row] = await db().select().from(users).where(eq(users.id, userId));
  if (!row || row.deactivatedAt) redirect("/signin");

  const user: CurrentUser = {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    agencyId: row.agencyId,
  };
  if (permission && !can(user.role, permission)) redirect("/no-access");
  return user;
}
