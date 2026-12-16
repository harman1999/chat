import { randomUUID } from "node:crypto";
import { query, queryOne } from "../db/client";
import { generateSecret, hashSecret } from "../lib/secrets";
import { roleIdFor } from "./roles";
import { usernameFrom, usersRepo, type CreateUserResult } from "./users";
import type { InviteLink, InvitePreview } from "../../src/types";

/** Where a new member lands, so their first screen is not an empty sidebar. */
const DEFAULT_CHANNELS = ["general"];

interface LinkRow {
  id: string;
  token_prefix: string;
  created_at: Date;
  expires_at: Date;
  max_uses: number | null;
  use_count: number;
  revoked_at: Date | null;
  creator_name: string;
  guest: boolean;
  access_days: number | null;
  channel_names: string[] | null;
  private_channel_names: string[] | null;
}

function mapLink(row: LinkRow): InviteLink {
  return {
    id: row.id,
    tokenPrefix: row.token_prefix,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    maxUses: row.max_uses,
    useCount: row.use_count,
    createdByName: row.creator_name,
    guest: row.guest,
    accessDays: row.access_days,
    channelNames: row.channel_names ?? [],
    privateChannelNames: row.private_channel_names ?? [],
  };
}

/** Why a link cannot be used. Each has a different fix for the person holding it. */
export type InviteProblem = "not_found" | "expired" | "revoked" | "used_up";

export const invitesRepo = {
  /**
   * Creates a link and returns its token in plaintext exactly once. Only the
   * hash is stored, so a lost link is replaced, not recovered.
   */
  async create(input: {
    workspaceId: string;
    createdBy: string;
    expiresInDays: number;
    maxUses: number | null;
    /** Makes a guest link (the caller has already checked that guests are allowed). */
    guest?: { channelIds: string[]; privateChannelIds?: string[]; accessDays: number; lockChannels?: boolean; maxChannels?: number };
  }): Promise<{ link: InviteLink; token: string }> {
    const id = `inv_${randomUUID()}`;
    const secret = generateSecret("inv");
    await query(
      `INSERT INTO invite_links (id, workspace_id, token_hash, token_prefix, created_by, expires_at, max_uses, guest, channel_ids, access_days, private_channel_ids, lock_channels, max_channels)
       VALUES ($1,$2,$3,$4,$5, now() + ($6 || ' days')::interval, $7, $8, $9::text[], $10, $11::text[], $12, $13)`,
      [
        id, input.workspaceId, secret.hash, secret.prefix, input.createdBy, input.expiresInDays, input.maxUses,
        Boolean(input.guest), input.guest?.channelIds ?? [], input.guest?.accessDays ?? null, input.guest?.privateChannelIds ?? [], Boolean(input.guest?.lockChannels), input.guest?.maxChannels ?? null,
      ],
    );
    const links = await invitesRepo.listActive(input.workspaceId);
    return { link: links.find((link) => link.id === id) as InviteLink, token: secret.plaintext };
  },

  /**
   * The public channels (of this workspace, not archived) among `ids`, for a guest link. A link that
   * names anything else — a private channel, a direct message, another workspace's channel — is refused
   * by the caller, so a guest link can never reach further than a public channel.
   */
  async publicChannelsAmong(workspaceId: string, ids: string[]): Promise<{ id: string; name: string }[]> {
    if (ids.length === 0) return [];
    return query<{ id: string; name: string }>(
      `SELECT id, name FROM channels
        WHERE workspace_id = $1 AND kind = 'public' AND NOT is_archived AND id = ANY($2::text[])`,
      [workspaceId, ids],
    );
  },

  /**
   * The private channels of this workspace among `ids` that the person `creatorId` is a member of (and is an active account):
   * the only ones a link may bring a guest into. Used when the link is made, and again every time it is used — a link
   * cannot outlive its maker's place in the channel, so someone who has left a private channel (or been deactivated)
   * cannot go on opening it to outsiders through an old link.
   */
  async privateChannelsOf(workspaceId: string, creatorId: string, ids: string[]): Promise<{ id: string; name: string }[]> {
    if (ids.length === 0) return [];
    return query<{ id: string; name: string }>(
      `SELECT c.id, c.name FROM channels c
        WHERE c.workspace_id = $1 AND c.kind = 'private' AND NOT c.is_archived AND c.id = ANY($3::text[])
          AND EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = $2)
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = $2 AND u.account_status = 'active')`,
      [workspaceId, creatorId, ids],
    );
  },

  /** Links that can still be used — not revoked, not expired, not used up. */
  async listActive(workspaceId: string): Promise<InviteLink[]> {
    const rows = await query<LinkRow>(
      `SELECT l.id, l.token_prefix, l.created_at, l.expires_at, l.max_uses, l.use_count,
              l.revoked_at, u.display_name AS creator_name, l.guest, l.access_days,
              (SELECT array_agg(c.name ORDER BY c.name) FROM channels c WHERE c.id = ANY(l.channel_ids || l.private_channel_ids)) AS channel_names,
              (SELECT array_agg(c.name ORDER BY c.name) FROM channels c WHERE c.id = ANY(l.private_channel_ids)) AS private_channel_names
         FROM invite_links l JOIN users u ON u.id = l.created_by
        WHERE l.workspace_id = $1 AND l.revoked_at IS NULL AND l.expires_at > now()
          AND (l.max_uses IS NULL OR l.use_count < l.max_uses)
        ORDER BY l.created_at DESC
        LIMIT 100`,
      [workspaceId],
    );
    return rows.map(mapLink);
  },

  async revoke(id: string, workspaceId: string): Promise<boolean> {
    const rows = await query<{ id: string }>(
      `UPDATE invite_links SET revoked_at = now()
        WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL RETURNING id`,
      [id, workspaceId],
    );
    return rows.length > 0;
  },

  /**
   * What the join page shows before anyone signs up. Says *why* a link is
   * unusable — expired, revoked, used up — because each needs a different fix,
   * and the token is too long to guess, so naming the reason leaks nothing.
   */
  /** A reason to refuse this address, when the workspace restricts sign-up to some email domains (System settings); otherwise null. */
  async domainProblem(workspaceId: string, email: string): Promise<string | null> {
    const row = await queryOne<{ restrict: boolean | null; domains: string[] | null }>(
      `SELECT (settings->>'restrictSignupDomain')::boolean AS restrict,
              ARRAY(SELECT lower(jsonb_array_elements_text(COALESCE(settings->'signupDomains', '[]'::jsonb)))) AS domains
         FROM workspaces WHERE id = $1`,
      [workspaceId],
    );
    if (!row?.restrict) return null;
    const domain = email.trim().toLowerCase().split("@").pop() ?? "";
    return (row.domains ?? []).includes(domain) ? null : "This workspace only accepts people with an email address from its own domains.";
  },

  /** The workspace an invite link belongs to, or null when there is no such link. */
  async workspaceOf(token: string): Promise<string | null> {
    const row = await queryOne<{ workspace_id: string }>(`SELECT workspace_id FROM invite_links WHERE token_hash = $1`, [hashSecret(token)]);
    return row?.workspace_id ?? null;
  },

  async preview(token: string): Promise<{ ok: true; preview: InvitePreview } | { ok: false; reason: InviteProblem }> {
    const row = await queryOne<{
      expires_at: Date; max_uses: number | null; use_count: number; revoked_at: Date | null;
      workspace_name: string; inviter_name: string;
      guest: boolean; access_days: number | null; channel_names: string[] | null; private_channel_names: string[] | null;
    }>(
      `SELECT l.expires_at, l.max_uses, l.use_count, l.revoked_at,
              w.name AS workspace_name, u.display_name AS inviter_name, l.guest, l.access_days,
              (SELECT array_agg(c.name ORDER BY c.name) FROM channels c
                WHERE c.workspace_id = l.workspace_id AND NOT c.is_archived AND (
                  (c.id = ANY(l.channel_ids) AND c.kind = 'public')
                  OR (c.id = ANY(l.private_channel_ids) AND c.kind = 'private'
                      AND EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = l.created_by)))) AS channel_names,
              (SELECT array_agg(c.name ORDER BY c.name) FROM channels c
                WHERE c.workspace_id = l.workspace_id AND NOT c.is_archived AND c.id = ANY(l.private_channel_ids) AND c.kind = 'private'
                  AND EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = l.created_by)) AS private_channel_names
         FROM invite_links l
         JOIN workspaces w ON w.id = l.workspace_id
         JOIN users u ON u.id = l.created_by
        WHERE l.token_hash = $1`,
      [hashSecret(token)],
    );
    if (!row) return { ok: false, reason: "not_found" };
    if (row.revoked_at) return { ok: false, reason: "revoked" };
    if (row.expires_at.getTime() <= Date.now()) return { ok: false, reason: "expired" };
    if (row.max_uses !== null && row.use_count >= row.max_uses) return { ok: false, reason: "used_up" };

    return {
      ok: true,
      preview: {
        workspaceName: row.workspace_name,
        invitedByName: row.inviter_name,
        expiresAt: row.expires_at.toISOString(),
        guest: row.guest,
        accessDays: row.access_days,
        channelNames: row.channel_names ?? [],
        privateChannelNames: row.private_channel_names ?? [],
      },
    };
  },

  /**
   * Joins the workspace through a link.
   *
   * A use is claimed with a single conditional UPDATE, so two people accepting
   * a one-use link at the same moment cannot both get in: only one UPDATE finds
   * `use_count < max_uses` still true. If creating the account then fails — a
   * taken address, say — the use is handed back, so a failed attempt does not
   * burn a place on a limited link.
   */
  async accept(input: {
    token: string;
    fullName: string;
    email: string;
    password: string;
  }): Promise<
    | { ok: true; userId: string; workspaceId: string }
    | { ok: false; reason: InviteProblem }
    | { ok: false; reason: "account"; result: Exclude<CreateUserResult, { ok: true }> }
  > {
    const claimed = await queryOne<{ id: string; workspace_id: string; guest: boolean; access_days: number | null; channel_ids: string[]; private_channel_ids: string[]; created_by: string; lock_channels: boolean; max_channels: number | null }>(
      `UPDATE invite_links SET use_count = use_count + 1
        WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
          AND (max_uses IS NULL OR use_count < max_uses)
      RETURNING id, workspace_id, guest, access_days, channel_ids, private_channel_ids, created_by, lock_channels, max_channels`,
      [hashSecret(input.token)],
    );

    if (!claimed) {
      // Work out which reason applies, for the person holding the link.
      const why = await invitesRepo.preview(input.token);
      return { ok: false, reason: why.ok ? "used_up" : why.reason };
    }

    // The join form does not ask for a username, so one has to be found. Two
    // people called Ada Lovelace joining must both succeed — the second as
    // ada.lovelace2 — rather than the second being refused with no way to
    // choose another. Tried in order, since creating also re-checks for a clash
    // and so stays correct if two people with the same name join at once.
    const base = usernameFrom(input.fullName) || "member";
    // A link grants the least-privileged role (see migration 0006): a member, or for a guest link a
    // guest — which is lower still. The role is never taken from the request.
    const roleId = await roleIdFor(claimed.workspace_id, claimed.guest ? "guest" : "member");
    // Only those that exist here: a workspace without a #general must still be
    // joinable, rather than every invite failing on a missing channel. A guest gets
    // exactly the channels the link names (those that are still public and open), never the defaults.
    const channels = claimed.guest
      ? (await invitesRepo.publicChannelsAmong(claimed.workspace_id, claimed.channel_ids)).map((row) => row.name)
      : (
          await query<{ name: string }>(
            `SELECT name FROM channels WHERE workspace_id = $1 AND kind = 'public' AND name = ANY($2::text[])`,
            [claimed.workspace_id, DEFAULT_CHANNELS],
          )
        ).map((row) => row.name);
    let created: CreateUserResult | undefined;
    for (let attempt = 1; attempt <= 25; attempt += 1) {
      created = await usersRepo.create({
        workspaceId: claimed.workspace_id,
        email: input.email,
        fullName: input.fullName,
        password: input.password,
        username: attempt === 1 ? base : `${base}${attempt}`,
        roleId,
        channels,
        // Private channels the link names — and only those its maker is still in (see privateChannelsOf).
        privateChannelIds: claimed.guest
          ? (await invitesRepo.privateChannelsOf(claimed.workspace_id, claimed.created_by, claimed.private_channel_ids)).map((row) => row.id)
          : [],
      });
      if (created.ok || created.reason !== "username_taken") break;
    }
    created = created as CreateUserResult;

    if (!created.ok) {
      await query(`UPDATE invite_links SET use_count = use_count - 1 WHERE id = $1`, [claimed.id]);
      return { ok: false, reason: "account", result: created };
    }

    // The link is not tied to an address, so the one typed is only a claim until an administrator says otherwise.
    await query(`UPDATE users SET email_unverified = true WHERE id = $1`, [created.user.id]);
    // A guest's access runs out a fixed time after they join (the count starts here, not when the link was made).
    if (claimed.guest && claimed.access_days) {
      await query(`UPDATE users SET access_expires_at = now() + ($2 || ' days')::interval WHERE id = $1`, [created.user.id, claimed.access_days]);
    }
    // A link that locks its guest keeps them to exactly the channels they just joined (never one more, whoever adds them later).
    if (claimed.guest && claimed.lock_channels) {
      await query(
        `UPDATE users SET channel_limit = COALESCE((SELECT array_agg(cm.channel_id) FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
                                                      WHERE cm.user_id = users.id AND c.kind IN ('public','private')), '{}')
          WHERE id = $1`,
        [created.user.id],
      );
    }
    // A link with a number lets its guest into the channels it names, and then no more than that number in all.
    if (claimed.guest && claimed.max_channels !== null) {
      await query(`UPDATE users SET channel_cap = $2 WHERE id = $1`, [created.user.id, claimed.max_channels]);
    }
    return { ok: true, userId: created.user.id, workspaceId: claimed.workspace_id };
  },
};
