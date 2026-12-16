import { ForbiddenError } from "./session";
import { NotFoundError } from "./http";
import { channelsRepo } from "../repo/channels";
import { messagesRepo } from "../repo/messages";

/**
 * The channel of a message the caller may see, or a 404.
 *
 * Anything addressed by message id — reading it, its thread, reacting, saving,
 * following — has to pass through here. Channel membership is the only thing
 * that makes a message visible, and it also keeps workspaces apart: nobody is
 * a member of a channel outside their own. 404 rather than 403, so a message
 * id alone does not reveal that the message exists.
 */
export async function requireMessageAccess(messageId: string, userId: string): Promise<string> {
  const channelId = await messagesRepo.liveChannelOf(messageId);
  if (!channelId || !(await channelsRepo.isMember(channelId, userId))) {
    throw new NotFoundError("Message not found");
  }
  return channelId;
}

/** Like {@link requireMessageAccess}, for a change to the message or what hangs on it (pin, reaction, edit, delete): an archived channel is read-only. */
export async function requireMessageWrite(messageId: string, userId: string): Promise<string> {
  const channelId = await requireMessageAccess(messageId, userId);
  if (await channelsRepo.isArchived(channelId)) throw new ForbiddenError("This channel is archived. Unarchive it to change anything in it.");
  return channelId;
}
