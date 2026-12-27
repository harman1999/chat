import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { audit } from "@server/lib/audit";
import { requirePermission } from "@server/lib/permissions";
import { systemSettingsSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { DEFAULT_IDLE_MINUTES, limitMinutes } from "@server/lib/session-idle";
import { adminRepo } from "@server/repo/admin";
import { twoFactorRepo } from "@server/repo/twoFactor";
import { defaultSettings, workspacesRepo } from "@server/repo/workspaces";

export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_admin_settings");
  const [settings, identity] = await Promise.all([
    adminRepo.settings(workspaceId),
    workspacesRepo.identity(workspaceId),
  ]);
  // Defaults first, so a workspace missing a key still gets a whole object —
  // the settings page reads every field. The name is a column, not a setting:
  // it is what the switcher and every other screen show.
  // The two time limits are always sent in minutes; a workspace that last chose in whole hours is converted.
  const { sessionTimeoutHours, sessionIdleHours, ...rest } = settings as Record<string, unknown>;
  return json({
    ...defaultSettings(identity?.slug ?? "workspace", null),
    ...rest,
    sessionTimeoutMinutes: limitMinutes(rest.sessionTimeoutMinutes, sessionTimeoutHours, 720 * 60, 5),
    sessionIdleMinutes: limitMinutes(rest.sessionIdleMinutes, sessionIdleHours, DEFAULT_IDLE_MINUTES),
    workspaceName: identity?.name ?? "",
  });
});

export const PATCH = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_admin_settings");
  // Closed schema — same jsonb-merge reasoning as user preferences.
  const { workspaceName, sessionTimeoutHours, sessionIdleHours, ...patch } = await parseBody(request, systemSettingsSchema);
  // Whole hours (what an older client sends) are kept as minutes; the minutes value wins if both are sent.
  if (sessionTimeoutHours !== undefined && patch.sessionTimeoutMinutes === undefined) patch.sessionTimeoutMinutes = sessionTimeoutHours * 60;
  if (sessionIdleHours !== undefined && patch.sessionIdleMinutes === undefined) patch.sessionIdleMinutes = sessionIdleHours * 60;

  // How long messages and files are kept decides what is deleted for good: the Owner's call, like a legal hold.
  if ((patch.messageRetentionDays !== undefined || patch.fileRetentionDays !== undefined) && user.role !== "owner") {
    return problem(403, "owner_only", "Only the Owner can change how long messages and files are kept.");
  }

  // Requiring it before having it yourself would lock you out at the next sign-in.
  if (patch.twoFactorRequired && !(await twoFactorRepo.isEnabled(user.id))) {
    return problem(409, "enrol_first", "Set up two-factor for your own account first, in Settings → Profile.");
  }
  if (patch.passkeysRequired && (await twoFactorRepo.methods(user.id)).passkeys === 0) {
    return problem(409, "enrol_passkey_first", "Add a passkey to your own account first, in Settings → Profile.");
  }

  if (workspaceName !== undefined) {
    const previous = await workspacesRepo.name(workspaceId);
    if (previous !== workspaceName) {
      await workspacesRepo.rename(workspaceId, workspaceName);
      await audit({
        actorId: user.id,
        action: "workspace.renamed",
        category: "system",
        severity: "warning",
        target: `${previous ?? "?"} → ${workspaceName}`,
        request,
      });
    }
  }

  if (Object.keys(patch).length > 0) {
    await adminRepo.updateSettings(workspaceId, patch, [
      ...(patch.sessionTimeoutMinutes !== undefined ? ["sessionTimeoutHours"] : []),
      ...(patch.sessionIdleMinutes !== undefined ? ["sessionIdleHours"] : []),
    ]);
    await audit({
      actorId: user.id,
      action: "system.settings_updated",
      category: "system",
      severity: "critical",
      target: Object.keys(patch).join(", "),
      request,
    });
  }
  return noContent();
});
