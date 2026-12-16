import { randomUUID } from "node:crypto";
import { query } from "../db/client";
import type { AppNotification, NotificationKind } from "../../src/types";

interface NotificationRow {
  id: string;
  kind: NotificationKind;
  actor_id: string | null;
  channel_id: string | null;
  message_id: string | null;
  title: string;
  preview: string;
  is_read: boolean;
  created_at: Date;
}

/** Who might be emailed about a message, with what decides whether they are. */
export interface EmailTarget {
  userId: string;
  email: string;
  name: string;
  presence: "online" | "away" | "dnd" | "offline";
  timezone: string;
  /** The stored `notifications` preferences; fields added later may be missing. */
  notifications: {
    emailNotifications?: boolean;
    channelLevel?: "all" | "mentions" | "none";
    directMessages?: "all" | "mentions" | "none";
    threadReplies?: boolean;
    doNotDisturb?: { enabled: boolean; from: string; to: string };
  };
}

export const notificationsRepo = {
  /**
   * The people among `userIds` who belong to the conversation and can receive
   * mail: not bots, not deactivated. Membership is checked here so a mention of
   * someone outside a private channel never becomes an email about it.
   */
  async emailTargets(userIds: string[], channelId: string): Promise<EmailTarget[]> {
    if (userIds.length === 0) return [];
    const rows = await query<{
      id: string;
      email: string;
      display_name: string;
      presence: EmailTarget["presence"];
      timezone: string | null;
      preferences: { timezone?: string; notifications?: EmailTarget["notifications"] } | null;
    }>(
      `SELECT u.id, u.email, u.display_name, u.presence, u.timezone, p.preferences
         FROM users u
         JOIN channel_members m ON m.user_id = u.id AND m.channel_id = $2
         LEFT JOIN user_preferences p ON p.user_id = u.id
        WHERE u.id = ANY($1::text[]) AND NOT u.is_bot AND u.account_status <> 'deactivated'`,
      [userIds, channelId],
    );
    return rows.map((row) => ({
      userId: row.id,
      email: row.email,
      name: row.display_name,
      presence: row.presence,
      timezone: row.preferences?.timezone || row.timezone || "UTC",
      notifications: row.preferences?.notifications ?? {},
    }));
  },

  /** People following this thread who are in the channel (the same guard as `emailTargets`). */
  async threadFollowerIds(rootId: string, channelId: string): Promise<string[]> {
    const rows = await query<{ user_id: string }>(
      `SELECT tf.user_id FROM thread_follows tf
         JOIN channel_members m ON m.user_id = tf.user_id AND m.channel_id = $2
        WHERE tf.root_id = $1 LIMIT 2000`,
      [rootId, channelId],
    );
    return rows.map((row) => row.user_id);
  },

  /** Channel members who have watch words saved, with those words. Nobody gets any by default. */
  async watchWordsIn(channelId: string): Promise<{ userId: string; words: unknown }[]> {
    const rows = await query<{ user_id: string; words: unknown }>(
      `SELECT m.user_id, p.preferences->'notifications'->'keywords' AS words
         FROM channel_members m
         JOIN user_preferences p ON p.user_id = m.user_id
        WHERE m.channel_id = $1
          AND jsonb_typeof(p.preferences->'notifications'->'keywords') = 'array'
          AND jsonb_array_length(p.preferences->'notifications'->'keywords') > 0
        LIMIT 2000`,
      [channelId],
    );
    return rows.map((row) => ({ userId: row.user_id, words: row.words }));
  },

  async list(userId: string): Promise<AppNotification[]> {
    const rows = await query<NotificationRow>(
      `SELECT n.id, n.kind, n.actor_id, n.channel_id, n.message_id, n.title, n.preview, n.is_read, n.created_at
       FROM notifications n WHERE n.user_id = $1
         -- Not after the person has left the channel, or the message was deleted: the preview is the message's words.
         AND (n.channel_id IS NULL OR EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = n.channel_id AND m.user_id = n.user_id))
         AND (n.message_id IS NULL OR EXISTS (SELECT 1 FROM messages x WHERE x.id = n.message_id AND x.deleted_at IS NULL))
       ORDER BY n.created_at DESC LIMIT 60`,
      [userId],
    );

    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      actorId: row.actor_id ?? "",
      channelId: row.channel_id,
      messageId: row.message_id,
      title: row.title,
      preview: row.preview,
      createdAt: row.created_at.toISOString(),
      isRead: row.is_read,
    }));
  },

  async markRead(id: string, userId: string): Promise<void> {
    await query(`UPDATE notifications SET is_read = true WHERE id = $1 AND user_id = $2`, [id, userId]);
  },

  async markAllRead(userId: string): Promise<void> {
    await query(`UPDATE notifications SET is_read = true WHERE user_id = $1 AND NOT is_read`, [userId]);
  },

  /**
   * Fans a new message out to everyone who should hear about it.
   *
   * Returns the recipient alongside each notification: `AppNotification` has no
   * user id of its own (the feed is always "mine"), so the caller would
   * otherwise have nobody to address the realtime event to.
   */
  async createForMessage(input: {
    kind: NotificationKind;
    userIds: string[];
    actorId: string;
    channelId: string;
    messageId: string;
    title: string;
    preview: string;
  }): Promise<{ userId: string; notification: AppNotification }[]> {
    const recipients = input.userIds.filter((id) => id !== input.actorId);
    if (recipients.length === 0) return [];

    const created: { userId: string; notification: AppNotification }[] = [];
    for (const userId of recipients) {
      const id = `nt_${randomUUID()}`;
      await query(
        `INSERT INTO notifications (id, user_id, kind, actor_id, channel_id, message_id, title, preview)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, userId, input.kind, input.actorId, input.channelId, input.messageId, input.title, input.preview],
      );
      created.push({
        userId,
        notification: {
          id,
          kind: input.kind,
          actorId: input.actorId,
          channelId: input.channelId,
          messageId: input.messageId,
          title: input.title,
          preview: input.preview,
          createdAt: new Date().toISOString(),
          isRead: false,
        },
      });
    }
    return created;
  },

  /** A system notice that names who caused it and opens the channel (a card given to you, a call started). */
  async createNotice(input: { userId: string; actorId: string; channelId: string; title: string; preview: string }): Promise<AppNotification> {
    const id = `nt_${randomUUID()}`;
    await query(
      `INSERT INTO notifications (id, user_id, kind, actor_id, channel_id, message_id, title, preview)
       VALUES ($1,$2,'system',$3,$4,NULL,$5,$6)`,
      [id, input.userId, input.actorId, input.channelId, input.title, input.preview],
    );
    return {
      id, kind: "system", actorId: input.actorId, channelId: input.channelId, messageId: null,
      title: input.title, preview: input.preview, createdAt: new Date().toISOString(), isRead: false,
    };
  },

  async createCardAssigned(input: { userId: string; actorId: string; channelId: string; title: string; preview: string }): Promise<AppNotification> {
    return notificationsRepo.createNotice(input);
  },

  /** A notice from Helix itself to one person (a reminder). Not tied to anyone's action. */
  async createSystem(input: { userId: string; channelId: string | null; messageId: string | null; title: string; preview: string }): Promise<AppNotification> {
    const id = `nt_${randomUUID()}`;
    await query(
      `INSERT INTO notifications (id, user_id, kind, actor_id, channel_id, message_id, title, preview)
       VALUES ($1,$2,'system',NULL,$3,$4,$5,$6)`,
      [id, input.userId, input.channelId, input.messageId, input.title, input.preview],
    );
    return {
      id, kind: "system", actorId: "", channelId: input.channelId, messageId: input.messageId,
      title: input.title, preview: input.preview, createdAt: new Date().toISOString(), isRead: false,
    };
  },
};
