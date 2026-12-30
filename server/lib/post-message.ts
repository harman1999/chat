import type { Message, User } from "@/types";
import { maxMessageLength, messageTooLong } from "./limits";
import { inBackground } from "../db/client";
import { checkTextForChannel, dlpBlockedMessage, recordFlag } from "./dlp";
import { dispatchOutgoing } from "./dispatch";
import { publish } from "./events";
import { emailAboutMessage } from "./notify-email";
import { pushAboutMessage } from "./notify-push";
import { runWorkflows } from "./workflow-engine";
import { matchingWatchWord } from "./watch-words";
import { mayDo } from "./permission-checks";
import { channelsRepo } from "../repo/channels";
import { messagesRepo } from "../repo/messages";
import { notificationsRepo } from "../repo/notifications";
import { threadsRepo } from "../repo/threads";

/** Usernames the body mentions; ids are resolved server-side, never trusted. */
function mentionedUsernames(body: string): string[] {
  return [...body.matchAll(/(?:^|\s)@([a-z0-9._-]+)/gi)].map((match) => match[1].toLowerCase());
}

export type PostResult =
  | { ok: true; message: Message }
  | { ok: false; status: 400 | 403 | 422; code: "not_member" | "forbidden" | "channel_archived" | "invalid_request" | "invalid_thread" | "dlp_blocked" | "message_too_long"; message: string };

/**
 * Posts a message as `user` — everything that follows from it too: the live event, the mention
 * notifications, email and push, thread and watch-word notices, and outgoing webhooks. Used by the
 * request that sends a message and by the job that sends a scheduled one, so both behave the same.
 */
export async function postMessage(input: {
  user: User;
  workspaceId: string;
  channelId: string;
  text: string;
  threadRootId?: string | null;
  attachmentIds?: string[];
  /** Makes this a poll: the text above is its question. Not available to a scheduled message. */
  poll?: { options: string[]; closesAt?: string | null; maxVotes?: number | null };
  /** Set by a workflow's own action: what a workflow posts never starts another workflow. */
  viaWorkflow?: boolean;
}): Promise<PostResult> {
  const { user, workspaceId, channelId: id } = input;
  if (!(await channelsRepo.isMember(id, user.id))) {
    return { ok: false, status: 403, code: "not_member", message: "You are not a member of this channel" };
  }
  if (!(await mayDo(input.user, "p_msg_send"))) {
    return { ok: false, status: 403, code: "forbidden", message: "Your role does not allow sending messages" };
  }
  if (await channelsRepo.isArchived(id)) {
    return { ok: false, status: 403, code: "channel_archived", message: "This channel is archived. Unarchive it to post." };
  }
  const text = input.text.trim();
  if (input.poll && !text) {
    return { ok: false, status: 400, code: "invalid_request", message: "A poll needs a question" };
  }
  if (!text && !input.attachmentIds?.length) {
    return { ok: false, status: 400, code: "invalid_request", message: "A message needs text or an attachment" };
  }
  const tooLong = messageTooLong(text, await maxMessageLength(workspaceId));
  if (tooLong) return { ok: false, status: 400, code: "message_too_long", message: tooLong };
  const body = { threadRootId: input.threadRootId, attachmentIds: input.attachmentIds };

  // A reply must answer a message in this same channel — otherwise it would
  // attach to a thread somewhere the author cannot see.
  if (body.threadRootId && (await messagesRepo.channelOf(body.threadRootId)) !== id) {
    return { ok: false, status: 422, code: "invalid_thread", message: "That thread is not in this channel" };
  }

  // Sensitive data policy: a blocking rule stops the message; a flag-only rule lets it through and notes
  // it. The options are checked too — otherwise a poll would be a way around a word a channel blocks.
  const textToCheck = input.poll ? [text, ...input.poll.options].join("\n") : text;
  const verdict = await checkTextForChannel(workspaceId, await channelsRepo.hostWorkspaceOf(id), textToCheck);
  if (verdict.blocked.length > 0) {
    return { ok: false, status: 422, code: "dlp_blocked", message: dlpBlockedMessage(verdict.blocked) };
  }

  const message = await messagesRepo.create({
    channelId: id,
    authorId: user.id,
    body: text,
    threadRootId: body.threadRootId ?? null,
    attachmentIds: body.attachmentIds,
    mentionedUsernames: mentionedUsernames(text),
    poll: input.poll,
  });

  if (verdict.flagged.length > 0) await recordFlag(user.id, message.id, verdict.flagged);

  if (message.threadRootId) await threadsRepo.ensureFollowing(message.threadRootId, user.id);

  await publish("message.created", message, { channelId: id });

  // Notify the people mentioned; broader channel notifications are a
  // per-member preference and belong in a worker, not the request path.
  if (message.mentionedUserIds.length > 0) {
    const created = await notificationsRepo.createForMessage({
      kind: "mention",
      userIds: message.mentionedUserIds,
      actorId: user.id,
      channelId: id,
      messageId: message.id,
      title: `${user.displayName} mentioned you`,
      preview: text.slice(0, 160),
    });
    for (const { userId, notification } of created) {
      await publish("notification.created", notification, { userIds: [userId] });
    }
  }

  const channel = await channelsRepo.get(id, user.id, workspaceId);

  // Email for people who are away. Detached: a slow mail server must not hold
  // up the sender, and a failure there is not the sender's problem.
  // The same people, and a push to their phones and browsers (also detached; see notify-push.ts).
  if (channel?.kind === "dm" || channel?.kind === "group_dm") {
    const about = { kind: "direct" as const, recipientIds: channel.memberIds, actor: user, channelId: id, channelLabel: "", text };
    void inBackground(() => emailAboutMessage(about));
    void inBackground(() => pushAboutMessage(about));
  } else if (message.mentionedUserIds.length > 0) {
    const about = {
      kind: "mention" as const,
      recipientIds: message.mentionedUserIds,
      actor: user,
      channelId: id,
      channelLabel: `#${channel?.name ?? "a channel"}`,
      text,
    };
    void inBackground(() => emailAboutMessage(about));
    void inBackground(() => pushAboutMessage(about));
  }

  // Replies in a thread someone follows, and messages containing a word someone watches: the same email and
  // push, for people not already told above (a mention, or a direct message, is the stronger reason).
  if (channel && channel.kind !== "dm" && channel.kind !== "group_dm") {
    const told = new Set<string>([user.id, ...message.mentionedUserIds]);
    const label = `#${channel.name}`;
    void inBackground(async () => {
      try {
        if (message.threadRootId) {
          const followers = (await notificationsRepo.threadFollowerIds(message.threadRootId, id)).filter((who) => !told.has(who));
          followers.forEach((who) => told.add(who));
          if (followers.length > 0) {
            const about = { kind: "thread" as const, recipientIds: followers, actor: user, channelId: id, channelLabel: label, text };
            void emailAboutMessage(about);
            void pushAboutMessage(about);
          }
        }
        const byWord = new Map<string, string[]>();
        for (const { userId, words } of await notificationsRepo.watchWordsIn(id)) {
          if (told.has(userId)) continue;
          const word = matchingWatchWord(text, words);
          if (word) byWord.set(word, [...(byWord.get(word) ?? []), userId]);
        }
        for (const [word, recipientIds] of byWord) {
          const about = { kind: "keyword" as const, recipientIds, actor: user, channelId: id, channelLabel: label, text, detail: word };
          void emailAboutMessage(about);
          void pushAboutMessage(about);
        }
      } catch (error) {
        console.error("[notify] thread and keyword notifications failed:", String(error));
      }
    });
  }

  // Detached on purpose: a slow external endpoint must not hold up the sender.
  inBackground(() => dispatchOutgoing({
    workspaceId,
    message,
    author: user,
    channelName: channel?.name ?? "",
  }));

  if (!input.viaWorkflow) {
    void inBackground(() => runWorkflows({ kind: "message", workspaceId, channelId: id, channelName: channel?.name ?? "", text, userName: user.displayName, userId: user.id }));
  }

  return { ok: true, message };
}
