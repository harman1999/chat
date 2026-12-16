import { handler, json } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { scanConfig } from "@server/lib/scan";
import { requireSession } from "@server/lib/session";

/**
 * Whether uploads are scanned for malware — a fact about how the server is set up
 * (CLAMAV_HOST), shown on the File storage page. Never the address itself.
 */
export const GET = handler(async () => {
  const { user } = await requireSession();
  await requirePermission(user.id, "p_admin_settings");
  const config = scanConfig();
  return json({ enabled: Boolean(config), engine: config ? "ClamAV" : null, onError: config?.onError ?? null });
});
