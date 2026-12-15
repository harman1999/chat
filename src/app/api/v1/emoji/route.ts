import { audit } from "@server/lib/audit";
import { handler, json, problem } from "@server/lib/http";
import { declaredSize, readImage, sniffEmoji } from "@server/lib/images";
import { isGuest } from "@server/lib/guests";
import { UPLOAD_RULE } from "@server/lib/rate-limit";
import { refuseIfNotClean } from "@server/lib/scan-response";
import { requireSession } from "@server/lib/session";
import { EMOJI_NAME, MAX_CUSTOM_EMOJI, MAX_EMOJI_BYTES, MAX_EMOJI_PIXELS, emojiRepo } from "@server/repo/emoji";

/** The workspace's custom emoji, for its members. */
export const GET = handler(async () => {
  const { workspaceId } = await requireSession();
  return json({ items: await emojiRepo.list(workspaceId) });
});

/**
 * Adds one: the body is the image (PNG, JPEG, WebP or GIF — animated too — up to 256 KB), the name is `?name=party_parrot`.
 * Any member may add; the person who added it, or an administrator, may remove it.
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  // Custom emoji are shared with the whole workspace; a guest is limited to the channels they were given.
  if (await isGuest(user.id)) return problem(403, "forbidden", "Guests cannot add custom emoji.");
  const name = (new URL(request.url).searchParams.get("name") ?? "").trim().toLowerCase();
  if (!EMOJI_NAME.test(name)) return problem(422, "invalid_name", "Use 2 to 32 lowercase letters, digits or underscores for the name.");

  const image = await readImage(request, MAX_EMOJI_BYTES, sniffEmoji);
  if (!image.ok) {
    if (image.status === 413) return problem(413, "file_too_large", "An emoji must be 256 KB or smaller.");
    if (image.status === 400) return problem(400, "empty_file", "Choose an image to upload.");
    return problem(415, "unsupported_image", "Use a PNG, JPEG, WebP or GIF image.");
  }
  const size = declaredSize(image.data, image.mime);
  if (size && (size.width > MAX_EMOJI_PIXELS || size.height > MAX_EMOJI_PIXELS || size.width === 0 || size.height === 0)) {
    return problem(422, "image_dimensions", `An emoji can be at most ${MAX_EMOJI_PIXELS} × ${MAX_EMOJI_PIXELS} pixels.`);
  }
  const unclean = await refuseIfNotClean(image.data, "custom emoji", user.id, request);
  if (unclean) return unclean;

  const made = await emojiRepo.create({ workspaceId, name, data: image.data, mime: image.mime, createdBy: user.id });
  if (!made.ok) {
    return made.reason === "taken"
      ? problem(409, "name_taken", `There is already an emoji called :${name}:.`)
      : problem(409, "too_many_emoji", `A workspace can have at most ${MAX_CUSTOM_EMOJI} custom emoji.`);
  }
  await audit({ actorId: user.id, action: "emoji.added", category: "system", severity: "info", target: `:${name}:`, request });
  return json(made.emoji, { status: 201 });
}, { rateLimit: UPLOAD_RULE });
