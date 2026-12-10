/**
 * Uploaded images — workspace logos and profile photos.
 *
 * Formats an image may be. SVG is left out on purpose: it can carry script,
 * and these are shown to everyone in a workspace.
 */
import { readBytes } from "./body";

export type ImageMime = "image/png" | "image/jpeg" | "image/webp";
/** Custom emoji may also be GIFs (animated ones); profile photos and logos may not. */
export type EmojiMime = ImageMime | "image/gif";

export const MAX_LOGO_BYTES = 1024 * 1024;
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

/**
 * Identifies an image by its first bytes, not by what the client says it is.
 * A declared Content-Type is only a claim; the bytes are what a browser will
 * actually interpret.
 */
export function sniffImage(data: Buffer): ImageMime | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 12 && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

/** The formats a custom emoji may be: the usual three, and GIF (by its "GIF87a" / "GIF89a" first bytes). */
export function sniffEmoji(data: Buffer): EmojiMime | null {
  if (data.length >= 10 && (data.toString("latin1", 0, 6) === "GIF87a" || data.toString("latin1", 0, 6) === "GIF89a")) return "image/gif";
  return sniffImage(data);
}

/**
 * The pixel size a PNG or GIF declares in its header, or null for other formats (JPEG and WebP are not read). A small
 * file can declare an enormous picture that a browser then allocates memory for; the byte limit alone does not stop that.
 */
export function declaredSize(data: Buffer, mime: EmojiMime): { width: number; height: number } | null {
  if (mime === "image/gif" && data.length >= 10) return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  if (mime === "image/png" && data.length >= 24) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  return null;
}

/**
 * Reads an image upload's body within a byte limit: refused on the declared
 * length before buffering, then checked on what actually arrived.
 */
export async function readImage(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; data: Buffer; mime: ImageMime } | { ok: false; status: 400 | 413 | 415 }>;
export async function readImage(
  request: Request,
  maxBytes: number,
  sniff: (data: Buffer) => EmojiMime | null,
): Promise<{ ok: true; data: Buffer; mime: EmojiMime } | { ok: false; status: 400 | 413 | 415 }>;
export async function readImage(
  request: Request,
  maxBytes: number,
  sniff: (data: Buffer) => EmojiMime | null = sniffImage,
): Promise<{ ok: true; data: Buffer; mime: EmojiMime } | { ok: false; status: 400 | 413 | 415 }> {
  // Counted as it arrives, so a body sent in chunks cannot skip the limit.
  const data = await readBytes(request, maxBytes);
  if (!data) return { ok: false, status: 413 };
  if (data.byteLength === 0) return { ok: false, status: 400 };
  if (data.byteLength > maxBytes) return { ok: false, status: 413 };
  const mime = sniff(data);
  return mime ? { ok: true, data, mime } : { ok: false, status: 415 };
}

/** Headers for serving a stored image: its sniffed type, and nothing else allowed. */
export function imageHeaders(mime: EmojiMime): HeadersInit {
  return {
    "Content-Type": mime,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
    // URLs carry a version, so a changed image is a new URL.
    "Cache-Control": "private, max-age=31536000, immutable",
  };
}
