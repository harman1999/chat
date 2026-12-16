import { randomUUID } from "node:crypto";
import { query, queryOne, transaction } from "../db/client";
import { visibleToGuest } from "../lib/guests";
import { hashPassword } from "../lib/password";
import { defaultPreferences } from "../../src/config";
import { roleIdFor } from "./roles";
import { datedKey, storage } from "../lib/storage";
import type { ImageMime } from "../lib/images";
import type { PresenceStatus, User, UserPreferences, UserSession } from "../../src/types";

export const USER_COLUMNS = `
  u.id, u.username, u.display_name, u.full_name, u.email, u.title, u.department,
  u.timezone, u.avatar_url, u.avatar_color, u.presence, u.status_emoji, u.status_text,
  u.status_expires_at, u.role, u.is_bot, u.last_active_at, u.email_unverified
`;

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  full_name: string;
  email: string;
  title: string;
  department: string;
  timezone: string;
  avatar_url: string | null;
  avatar_color: number;
  presence: PresenceStatus;
  status_emoji: string | null;
  status_text: string | null;
  status_expires_at: Date | null;
  role: User["role"];
  is_bot: boolean;
  /** The address was claimed, not proved (migration 0041): single sign-on and the directory do not link to it. */
  email_unverified: boolean;
  last_active_at: Date;
}

export function mapUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    fullName: row.full_name,
    email: row.email,
    title: row.title,
    department: row.department,
    timezone: row.timezone,
    avatarUrl: row.avatar_url,
    avatarColor: row.avatar_color,
    presence: row.presence,
    customStatus:
      row.status_text
        ? {
            emoji: row.status_emoji ?? "💬",
            text: row.status_text,
            expiresAt: row.status_expires_at?.toISOString() ?? null,
          }
        : null,
    role: row.role,
    isBot: row.is_bot,
    lastActiveAt: row.last_active_at.toISOString(),
  };
}

export interface CreateUserInput {
  workspaceId: string;
  email: string;
  fullName: string;
  password: string;
  username?: string;
  roleId?: string;
  title?: string;
  department?: string;
  timezone?: string;
  /** Public channels to join, by name. */
  channels?: string[];
  /** Private channels to join, by id: only for a caller that has already decided they may (see the invite link). */
  privateChannelIds?: string[];
}

/** Why a create was refused, so the caller can say which field to fix. */
export type CreateUserFailure =
  | { reason: "email_taken" }
  | { reason: "username_taken"; username: string }
  | { reason: "unknown_role"; roleId: string }
  | { reason: "unknown_channels"; names: string[] };

export type CreateUserResult =
  | { ok: true; user: User; channels: { id: string; name: string }[] }
  | ({ ok: false } & CreateUserFailure);

/** "Ada Lovelace" -> "ada.lovelace", the convention the seed uses. */
export function usernameFrom(fullName: string): string {
  return fullName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.|\.$/g, "");
}

/** Derived so two people rarely land on the same avatar colour. */
function avatarColor(seed: string, buckets = 8): number {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return Math.abs(hash) % buckets;
}

export const usersRepo = {
  /**
   * The workspace directory. Capped rather than paged: the client builds a
   * lookup map from it, so a partial page would silently render "Unknown" for
   * whoever fell off the end. Past this size the directory needs a different
   * shape — search-on-demand rather than a full list.
   */
  /** With `guestViewer`, only the people that guest may see (themselves and those they share a channel with). */
  async list(workspaceId: string, limit = 1_000, guestViewer: string | null = null): Promise<User[]> {
    const rows = await query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users u
       WHERE u.workspace_id = $1 AND u.account_status <> 'deactivated' AND ${visibleToGuest("$3", "u.id")}
       ORDER BY u.display_name
       LIMIT $2`,
      [workspaceId, limit, guestViewer],
    );
    return rows.map(mapUser);
  },

  /**
   * Creates an account outright.
   *
   * Every refusal is a typed result rather than a thrown error, because each
   * one names a different field for the caller to correct — an HTTP layer that
   * could only say "409" would not know which.
   */
  async create(input: CreateUserInput): Promise<CreateUserResult> {
    const username = input.username?.trim() || usernameFrom(input.fullName);
    const email = input.email.trim().toLowerCase();
    const roleId = input.roleId ?? (await roleIdFor(input.workspaceId, "member"));

    // users.role_id carries no foreign key, so an unknown id would be written
    // silently and only surface later as a broken permission check.
    const role = await queryOne<{ id: string; kind: string | null }>(
      `SELECT id, kind FROM roles WHERE id = $1 AND workspace_id = $2`,
      [roleId, input.workspaceId],
    );
    if (!role) return { ok: false, reason: "unknown_role", roleId };

    const clash = await queryOne<{ email: string }>(
      `SELECT email FROM users WHERE workspace_id = $1 AND (email = $2 OR username = $3)`,
      [input.workspaceId, email, username],
    );
    if (clash) {
      return clash.email === email
        ? { ok: false, reason: "email_taken" }
        : { ok: false, reason: "username_taken", username };
    }

    // Channels named by the caller; or, when none are named at all, the workspace's default channels
    // (Administration → System). Naming an empty list means "none". Without this a new person belonged
    // to no channel and opened the app to nothing.
    // A guest gets only what is named: never the workspace's default channels.
    const wanted = input.channels ?? [];
    const channels =
      input.channels === undefined && role.kind !== "guest"
        ? await query<{ id: string; name: string }>(
            `SELECT c.id, c.name FROM channels c
             WHERE c.workspace_id = $1 AND c.kind = 'public' AND NOT c.is_archived
               AND c.id IN (SELECT jsonb_array_elements_text(COALESCE(w.settings->'defaultChannelIds', '[]'::jsonb))
                            FROM workspaces w WHERE w.id = $1)`,
            [input.workspaceId],
          )
        : wanted.length
          ? await query<{ id: string; name: string }>(
              `SELECT id, name FROM channels
               WHERE workspace_id = $1 AND kind = 'public' AND name = ANY($2::text[])`,
              [input.workspaceId, wanted],
            )
          : [];
    const missing = wanted.filter((name) => !channels.some((channel) => channel.name === name));
    if (missing.length) return { ok: false, reason: "unknown_channels", names: missing };
    // Private channels are only ever joined by id, from a caller that has already checked who may let whom in (an invite link
    // that names them on purpose); a name in `channels` never reaches a private one.
    const privateChannels = input.privateChannelIds?.length
      ? await query<{ id: string; name: string }>(
          `SELECT id, name FROM channels WHERE workspace_id = $1 AND kind = 'private' AND NOT is_archived AND id = ANY($2::text[])`,
          [input.workspaceId, input.privateChannelIds],
        )
      : [];
    channels.push(...privateChannels);

    const id = `u_${randomUUID()}`;
    const passwordHash = await hashPassword(input.password);

    await transaction(async (client) => {
      await client.query(
        `INSERT INTO users (
           id, workspace_id, username, display_name, full_name, email, password_hash,
           title, department, timezone, avatar_color, role, role_id, account_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active')`,
        [
          id,
          input.workspaceId,
          username,
          input.fullName,
          input.fullName,
          email,
          passwordHash,
          input.title ?? "",
          input.department ?? "",
          input.timezone || "UTC",
          avatarColor(id),
          // `role` is the legacy display column; `role_id` is what permissions
          // read. It follows the role's kind; a custom role counts as member.
          role.kind ?? "member",
          roleId,
        ],
      );

      await client.query(`INSERT INTO user_preferences (user_id, preferences) VALUES ($1,$2)`, [
        id,
        JSON.stringify(defaultPreferences),
      ]);

      for (const channel of channels) {
        // channels.member_count follows from a trigger (migration 0003).
        await client.query(
          `INSERT INTO channel_members (channel_id, user_id, last_read_at)
           VALUES ($1,$2,now()) ON CONFLICT DO NOTHING`,
          [channel.id, id],
        );
      }
    });

    const user = await usersRepo.get(id);
    // The row was just written in a committed transaction, so this cannot miss.
    return { ok: true, user: user as User, channels };
  },

  /**
   * Replaces a profile photo. The new file is written before the row points at
   * it, and the old one removed only after, so a failure part-way never
   * leaves the profile pointing at nothing. Returns the new URL.
   */
  async setAvatar(userId: string, data: Buffer, mime: ImageMime): Promise<string> {
    const previous = await queryOne<{ avatar_key: string | null }>(
      `SELECT avatar_key FROM users WHERE id = $1`,
      [userId],
    );
    const key = datedKey("avatars", userId, randomUUID());
    await storage.put(key, data);
    // Versioned, so every screen that cached the old photo fetches the new one.
    const url = `/api/v1/users/${userId}/avatar?v=${Date.now()}`;
    await query(`UPDATE users SET avatar_key = $2, avatar_mime = $3, avatar_url = $4 WHERE id = $1`, [
      userId,
      key,
      mime,
      url,
    ]);
    if (previous?.avatar_key) await storage.remove(previous.avatar_key);
    return url;
  },

  async clearAvatar(userId: string): Promise<void> {
    const previous = await queryOne<{ avatar_key: string | null }>(
      `SELECT avatar_key FROM users WHERE id = $1`,
      [userId],
    );
    await query(`UPDATE users SET avatar_key = NULL, avatar_mime = NULL, avatar_url = NULL WHERE id = $1`, [userId]);
    if (previous?.avatar_key) await storage.remove(previous.avatar_key);
  },

  /** A photo to serve, only for someone in the given workspace. */
  async avatarOf(userId: string, workspaceId: string): Promise<{ key: string; mime: ImageMime } | null> {
    const row = await queryOne<{ avatar_key: string | null; avatar_mime: ImageMime | null }>(
      `SELECT avatar_key, avatar_mime FROM users WHERE id = $1 AND workspace_id = $2`,
      [userId, workspaceId],
    );
    return row?.avatar_key && row.avatar_mime ? { key: row.avatar_key, mime: row.avatar_mime } : null;
  },

  /** With a workspace, only someone in it — for anything a caller can name by id. */
  async get(id: string, workspaceId?: string): Promise<User | null> {
    const row = await queryOne<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users u WHERE u.id = $1 AND ($2::text IS NULL OR u.workspace_id = $2)`,
      [id, workspaceId ?? null],
    );
    return row ? mapUser(row) : null;
  },

  /**
   * Every sign-in-capable account with this email, one per workspace at most,
   * optionally only the one in the workspace with this slug.
   */
  async accountsForSignIn(email: string, workspaceSlug?: string) {
    return query<UserRow & {
      password_hash: string | null; account_status: string; passkey_only: boolean;
      workspace_id: string; workspace_slug: string; workspace_name: string;
    }>(
      `SELECT ${USER_COLUMNS}, u.password_hash, u.account_status, u.passkey_only,
              w.id AS workspace_id, w.slug AS workspace_slug, w.name AS workspace_name
         FROM users u JOIN workspaces w ON w.id = u.workspace_id
        WHERE lower(u.email) = lower($1) AND NOT u.is_bot
          AND w.archived_at IS NULL
          AND ($2::text IS NULL OR w.slug = $2)
        ORDER BY w.name
        LIMIT 50`,
      [email, workspaceSlug ?? null],
    );
  },

  /** "active", "deactivated", …; null when there is no such person. */
  async accountStatus(userId: string): Promise<string | null> {
    const row = await queryOne<{ account_status: string }>(`SELECT account_status FROM users WHERE id = $1`, [userId]);
    return row?.account_status ?? null;
  },

  async findByEmail(workspaceId: string, email: string) {
    return queryOne<UserRow & { password_hash: string | null; account_status: string }>(
      `SELECT ${USER_COLUMNS}, u.password_hash, u.account_status
       FROM users u WHERE u.workspace_id = $1 AND lower(u.email) = lower($2)`,
      [workspaceId, email],
    );
  },

  async setPresence(userId: string, presence: PresenceStatus): Promise<void> {
    await query(`UPDATE users SET presence = $2, last_active_at = now() WHERE id = $1`, [
      userId,
      presence,
    ]);
  },

  async setCustomStatus(
    userId: string,
    status: { emoji: string; text: string; expiresAt: string | null } | null,
  ): Promise<void> {
    await query(
      `UPDATE users SET status_emoji = $2, status_text = $3, status_expires_at = $4 WHERE id = $1`,
      [userId, status?.emoji ?? null, status?.text ?? null, status?.expiresAt ?? null],
    );
  },

  async updateProfile(
    userId: string,
    input: { displayName: string; fullName: string; title: string; department: string; timezone: string },
  ): Promise<void> {
    await query(
      `UPDATE users SET display_name = $2, full_name = $3, title = $4, department = $5, timezone = $6
       WHERE id = $1`,
      [userId, input.displayName, input.fullName, input.title, input.department, input.timezone],
    );
  },

  async getPreferences(userId: string): Promise<UserPreferences | null> {
    const row = await queryOne<{ preferences: UserPreferences }>(
      `SELECT preferences FROM user_preferences WHERE user_id = $1`,
      [userId],
    );
    return row?.preferences ?? null;
  },

  async mergePreferences(userId: string, patch: Partial<UserPreferences>): Promise<void> {
    // jsonb || jsonb merges at the top level, which matches the client's
    // partial-update contract (it always sends whole sub-objects).
    await query(
      `INSERT INTO user_preferences (user_id, preferences, updated_at)
       VALUES ($1, $2::jsonb, now())
       ON CONFLICT (user_id) DO UPDATE
         SET preferences = user_preferences.preferences || EXCLUDED.preferences,
             updated_at = now()`,
      [userId, JSON.stringify(patch)],
    );
  },

  async listSessions(userId: string, currentSessionId: string): Promise<UserSession[]> {
    const rows = await query<{
      id: string;
      device_kind: UserSession["deviceKind"];
      device_label: string;
      browser: string;
      location: string;
      ip_address: string | null;
      last_active_at: Date;
      created_at: Date;
    }>(
      `SELECT id, device_kind, device_label, browser, location, ip_address::text,
              last_active_at, created_at
       FROM sessions WHERE user_id = $1 AND expires_at > now()
       ORDER BY last_active_at DESC
       LIMIT 50`,
      [userId],
    );

    return rows.map((row) => ({
      id: row.id,
      deviceKind: row.device_kind,
      deviceLabel: row.device_label,
      browser: row.browser,
      location: row.location || "Unknown location",
      ipAddress: row.ip_address ?? "—",
      lastActiveAt: row.last_active_at.toISOString(),
      createdAt: row.created_at.toISOString(),
      isCurrent: row.id === currentSessionId,
    }));
  },
};
