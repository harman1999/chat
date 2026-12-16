import { audit } from "./audit";
import { problem } from "./http";
import { checkUpload } from "./scan";

/**
 * The scan step shared by profile photos and workspace logos (attachments do the same inline): null when the
 * bytes may be stored, otherwise the response to send. An infected file is refused and the attempt audited; a
 * scanner that cannot answer means "try again", never "assume clean" (unless UPLOAD_SCAN_ON_ERROR=open).
 */
export async function refuseIfNotClean(data: Buffer, what: string, actorId: string, request: Request) {
  const verdict = await checkUpload(data);
  if (verdict.allow) return null;
  if (verdict.reason === "infected") {
    await audit({ actorId, action: "upload.malware_blocked", category: "system", severity: "critical", target: `${what} (${verdict.signature})`, request });
    return problem(422, "malware_detected", "This file was blocked because it appears to contain malware.");
  }
  return problem(503, "scan_unavailable", "The file could not be checked for malware just now. Please try again in a minute.", { "Retry-After": "30" });
}
