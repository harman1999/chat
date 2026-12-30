import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { env } from "../env";
import { createS3Storage, withFallback } from "./s3";

/**
 * Object storage behind a narrow interface.
 *
 * The local adapter writes under STORAGE_DIR and is what runs in development.
 * Swapping in S3/GCS means implementing these four methods against the SDK —
 * callers only ever see a storage key, never a path.
 */
export interface ObjectStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Renames an object in place (a channel becoming known after the upload). The source must exist. */
  move(fromKey: string, toKey: string): Promise<void>;
}

const root = resolve(process.cwd(), env.storageDir);

/** Rejects any key that would escape the storage root. */
function pathFor(key: string): string {
  const target = resolve(join(root, key));
  if (!target.startsWith(root + "/") && target !== root) {
    throw new Error("Invalid storage key");
  }
  return target;
}

export const localStorage: ObjectStorage = {
  async put(key, data) {
    const target = pathFor(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  },
  async get(key) {
    return readFile(pathFor(key));
  },
  async remove(key) {
    await unlink(pathFor(key)).catch(() => undefined);
  },
  async exists(key) {
    return stat(pathFor(key))
      .then(() => true)
      .catch(() => false);
  },
  async move(fromKey, toKey) {
    const from = pathFor(fromKey);
    const to = pathFor(toKey);
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
  },
};

/** S3 when S3_BUCKET is set (local files from before keep being read), otherwise the local disk. */
if (env.s3 && (!env.s3.accessKeyId || !env.s3.secretAccessKey)) {
  throw new Error("S3_BUCKET is set but S3_ACCESS_KEY_ID or S3_SECRET_ACCESS_KEY is missing");
}
export const storage: ObjectStorage = env.s3
  ? withFallback(createS3Storage(env.s3), localStorage)
  : localStorage;

/**
 * The day an object was stored, as YYYYMMDD in UTC (10 December 2026 is `20261210`): the folder it is kept
 * in, so what was stored on a given day can be found in the bucket (or on disk) without asking the database.
 * Year first, so a bucket listing is in date order. Every object's key is saved with its record, so objects
 * stored before this layout keep working where they are.
 */
export function dayFolder(now: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getUTCFullYear()}${two(now.getUTCMonth() + 1)}${two(now.getUTCDate())}`;
}

function safeName(fileName: string): string {
  return fileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120);
}

/** The day folder a key was stored under (the second path segment), so a later move keeps the original upload date. */
export function dayFolderOf(key: string): string {
  return key.split("/")[1] ?? dayFolder();
}

/**
 * Where a freshly-uploaded file goes before it is attached to any message: the channel (and so the
 * team) it will end up in is not known yet — a file is scanned and stored the moment it is picked,
 * before the message that will carry it is sent. Moved to `finalKeyFor`'s key once that is known.
 */
export function pendingKeyFor(fileId: string, userId: string, fileName: string, now: Date = new Date()): string {
  return `files/${dayFolder(now)}/teams/none/channels/pending/users/${userId}/${fileId}/${safeName(fileName)}`;
}

/**
 * Where a file lives once it is attached to a message: grouped by the team the channel belongs to
 * (or `none` for a channel in no team, and for a direct message), then the channel itself (a direct
 * message is a channel here too), then who sent it. The day folder is carried over from the pending
 * key, not read from the clock again, so a file sent hours after it was picked stays under the day it
 * was actually uploaded.
 */
export function finalKeyFor(
  fileId: string,
  userId: string,
  fileName: string,
  channelId: string,
  teamId: string | null,
  dayFolderValue: string,
): string {
  return `files/${dayFolderValue}/teams/${teamId ?? "none"}/channels/${channelId}/users/${userId}/${fileId}/${safeName(fileName)}`;
}

/** `avatars/20261210/<owner>/<id>`, `workspace-logos/…`, `emoji/…`: the same day folder for the smaller kinds. */
export function datedKey(kind: "avatars" | "workspace-logos" | "emoji", owner: string, id: string, now: Date = new Date()): string {
  return `${kind}/${dayFolder(now)}/${owner}/${id}`;
}

export function newAttachmentId(): string {
  return `att_${randomUUID()}`;
}
