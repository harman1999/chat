import { audit } from "./audit";
import { checkTextForChannel, dlpBlockedMessage } from "./dlp";
import { problem } from "./http";
import { channelsRepo } from "../repo/channels";

/**
 * The data policy for text that is not a message but is read like one (a board card, a comment, a playbook): a 422 to return when a
 * rule blocks any of it, else null (flag-only rules are recorded). `channelId` is null for text that belongs to no channel.
 */
export async function refuseIfSensitive(workspaceId: string, channelId: string | null, texts: Array<string | undefined>, actorId: string): Promise<Response | null> {
  const hostWorkspace = channelId ? await channelsRepo.hostWorkspaceOf(channelId) : null;
  const blocked = new Set<string>();
  const flagged = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    const verdict = await checkTextForChannel(workspaceId, hostWorkspace, text);
    verdict.blocked.forEach((name) => blocked.add(name));
    verdict.flagged.forEach((name) => flagged.add(name));
  }
  if (blocked.size > 0) return problem(422, "dlp_blocked", dlpBlockedMessage([...blocked]).replace("This message was not sent", "This was not saved"));
  if (flagged.size > 0) await audit({ actorId, action: "dlp.flagged", category: "system", severity: "warning", target: `board or playbook text: ${[...flagged].join(", ")}` });
  return null;
}
