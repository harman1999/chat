import { ForbiddenError, getSession } from "./session";
import { hasPermission } from "./permission-checks";

export { hasAnyPermission, hasPermission, mayDo } from "./permission-checks";

export async function requirePermission(userId: string, permissionId: string): Promise<void> {
  // Every administrative route funnels through here, which makes it the single
  // place to state that administration is not something an integration token
  // does — regardless of what role its bot account happens to hold.
  const session = await getSession();
  if (session?.actor === "integration") {
    throw new ForbiddenError("Administration cannot be performed with an integration token");
  }
  if (!(await hasPermission(userId, permissionId))) {
    throw new ForbiddenError("You do not have permission to do that");
  }
}
