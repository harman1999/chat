import { env } from "@server/env";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { audit } from "@server/lib/audit";
import { guestsAllowed } from "@server/lib/guests";
import { sendMail, mailEnabled } from "@server/lib/mail";
import { inviteEmail } from "@server/lib/mail-templates";
import { requirePermission } from "@server/lib/permissions";
import { INVITE_RULE } from "@server/lib/rate-limit";
import { createInviteSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { rankOfUser } from "@server/lib/rank";
import { adminRepo } from "@server/repo/admin";
import { invitesRepo } from "@server/repo/invites";
import { usersRepo } from "@server/repo/users";
import { workspacesRepo } from "@server/repo/workspaces";

// A person must be signed in to invite: an integration token handing out
// workspace access is not something anyone should discover after the fact.

export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_user_invite");
  return json(await invitesRepo.listActive(workspaceId));
});

export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_user_invite");
  // "Anyone can invite" (System settings): when it is off, only administrators make invitations.
  if ((await adminRepo.settings(workspaceId)).allowPublicInvites !== true && ((await rankOfUser(workspaceId, user.id)) ?? 1) < 2) {
    return problem(403, "forbidden", "Only administrators can invite people to this workspace.");
  }
  const body = await parseBody(request, createInviteSchema);

  // Asked before anything is created: a link nobody was told about, made by a
  // request that was supposed to email people, would be a confusing leftover.
  const wanted = [...new Set(body.emails.map((email) => email.toLowerCase()))];
  if (wanted.length > 0 && !mailEnabled()) {
    return problem(
      503,
      "mail_unavailable",
      "Email is not set up here, so the link cannot be sent. Create it without addresses and share it yourself.",
    );
  }

  // A guest link: only while the workspace allows guests, and only for public channels of this workspace.
  let guest: { channelIds: string[]; privateChannelIds: string[]; accessDays: number; lockChannels: boolean; maxChannels?: number } | undefined;
  if (body.guest) {
    if (!(await guestsAllowed(workspaceId))) {
      return problem(422, "guests_not_allowed", "Guest accounts are turned off. Turn them on under Administration → System first.");
    }
    const found = await invitesRepo.publicChannelsAmong(workspaceId, body.guest.channelIds);
    const unknown = body.guest.channelIds.filter((channelId) => !found.some((channel) => channel.id === channelId));
    if (unknown.length > 0) {
      return problem(422, "unknown_channels", "A guest link can only name public channels that exist here.");
    }
    // Private channels, on purpose and one by one: the person making the link has to be in each (they cannot hand out
    // a way into a conversation they cannot read), and has to say they know this lets an outsider into it.
    let privateChannelIds: string[] = [];
    if (body.guest.privateChannelIds.length > 0) {
      if (!body.guest.confirmPrivate) {
        return problem(422, "confirm_private", "This link would let a guest into private channels. Confirm that you mean to.");
      }
      const mine = await invitesRepo.privateChannelsOf(workspaceId, user.id, body.guest.privateChannelIds);
      if (mine.length !== new Set(body.guest.privateChannelIds).size) {
        return problem(422, "unknown_channels", "A guest link can only name private channels that you are a member of.");
      }
      privateChannelIds = mine.map((channel) => channel.id);
    }
    const bringsThemInto = new Set([...found.map((channel) => channel.id), ...privateChannelIds]).size;
    if (body.guest.maxChannels !== undefined && body.guest.maxChannels < bringsThemInto) {
      return problem(422, "cap_below_channels", `The link brings them into ${bringsThemInto} channel${bringsThemInto === 1 ? "" : "s"}, more than the ${body.guest.maxChannels} you allow. Allow at least ${bringsThemInto}, or name fewer channels.`);
    }
    guest = { channelIds: found.map((channel) => channel.id), privateChannelIds, accessDays: body.guest.accessDays, lockChannels: body.guest.lockChannels, maxChannels: body.guest.maxChannels };
  }

  const { link, token } = await invitesRepo.create({
    workspaceId,
    createdBy: user.id,
    expiresInDays: body.expiresInDays,
    maxUses: body.maxUses,
    guest,
  });
  const url = `${env.publicUrl}/join/${token}`;

  // People who already have an account here cannot use the link, so they are
  // reported rather than emailed.
  const alreadyMembers: string[] = [];
  const recipients: string[] = [];
  for (const email of wanted) {
    ((await usersRepo.findByEmail(workspaceId, email)) ? alreadyMembers : recipients).push(email);
  }

  const workspaceName = (await workspacesRepo.name(workspaceId)) ?? "your workspace";
  const results = await Promise.all(
    recipients.map(async (email) => ({
      email,
      sent: await sendMail(
        inviteEmail({
          to: email,
          inviterName: user.displayName,
          workspaceName,
          url,
          days: body.expiresInDays,
          guestAccessDays: guest?.accessDays ?? null,
        }),
      ),
    })),
  );
  const emailed = results.filter((result) => result.sent).map((result) => result.email);
  const failed = results.filter((result) => !result.sent).map((result) => result.email);

  await audit({
    actorId: user.id,
    action: "invite.link_created",
    category: "user",
    severity: "warning",
    target: `${link.tokenPrefix}… · ${body.expiresInDays}d · ${body.maxUses ?? "unlimited"} uses · ${emailed.length} emailed${guest ? ` · GUEST${guest.lockChannels ? " (kept to these channels)" : ""} ${guest.accessDays}d in ${link.channelNames.join(", ") || "no channels"}${link.privateChannelNames.length ? ` (PRIVATE: ${link.privateChannelNames.join(", ")})` : ""}` : ""}`,
    request,
  });

  // The only time the full URL exists anywhere.
  return json({ link, url, emailed, failed, alreadyMembers }, { status: 201 });
}, { rateLimit: INVITE_RULE });
