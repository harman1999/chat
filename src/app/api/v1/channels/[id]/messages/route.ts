import { handler, json, parseBody, problem } from "@server/lib/http";
import { dispatchOutgoing } from "@server/lib/dispatch";
import { publish } from "@server/lib/events";
import { messageBodySchema } from "@server/lib/schemas";
import { ForbiddenError, requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";
import { messagesRepo } from "@server/repo/messages";
import { emailAboutMessage } from "@server/lib/notify-email";
import { matchingWatchWord } from "@server/lib/watch-words";
import { pushAboutMessage } from "@server/lib/notify-push";
import { notificationsRepo } from "@server/repo/notifications";
import { threadsRepo } from "@server/repo/threads";

/** Usernames the body mentions; ids are resolved server-side, never trusted. */
function mentionedUsernames(body: string): string[] {
  return [...body.matchAll(/(?:^|\s)@([a-z0-9._-]+)/gi)].map((match) => match[1].toLowerCase());
}

export const GET = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  if (!(await channelsRepo.isMember(id, user.id))) {
    throw new ForbiddenError("You are not a member of this channel");
  }
  const cursor = new URL(request.url).searchParams.get("cursor");
  return json(await messagesRepo.list(id, user.id, cursor));
});

export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  if (!(await channelsRepo.isMember(id, user.id))) {
    throw new ForbiddenError("You are not a member of this channel");
  }
  if (await channelsRepo.isArchived(id)) {
    return problem(403, "channel_archived", "This channel is archived. Unarchive it to post.");
  }

  const body = await parseBody(request, messageBodySchema);
  const text = body.body.trim();
  if (!text && !body.attachmentIds?.length) {
    return problem(400, "invalid_request", "A message needs text or an attachment");
  }

  // A reply must answer a message in this same channel — otherwise it would
  // attach to a thread somewhere the author cannot see.
  if (body.threadRootId && (await messagesRepo.channelOf(body.threadRootId)) !== id) {
    return problem(422, "invalid_thread", "That thread is not in this channel");
  }

  const message = await messagesRepo.create({
    channelId: id,
    authorId: user.id,
    body: text,
    threadRootId: body.threadRootId ?? null,
    attachmentIds: body.attachmentIds,
    mentionedUsernames: mentionedUsernames(text),
  });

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
    void emailAboutMessage(about);
    void pushAboutMessage(about);
  } else if (message.mentionedUserIds.length > 0) {
    const about = {
      kind: "mention" as const,
      recipientIds: message.mentionedUserIds,
      actor: user,
      channelId: id,
      channelLabel: `#${channel?.name ?? "a channel"}`,
      text,
    };
    void emailAboutMessage(about);
    void pushAboutMessage(about);
  }

  // Replies in a thread someone follows, and messages containing a word someone watches: the same email and
  // push, for people not already told above (a mention, or a direct message, is the stronger reason).
  if (channel && channel.kind !== "dm" && channel.kind !== "group_dm") {
    const told = new Set<string>([user.id, ...message.mentionedUserIds]);
    const label = `#${channel.name}`;
    void (async () => {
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
    })();
  }

  // Detached on purpose: a slow external endpoint must not hold up the sender.
  dispatchOutgoing({
    workspaceId,
    message,
    author: user,
    channelName: channel?.name ?? "",
  });

  return json(message, { status: 201 });
});
