import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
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

/** `files/20261210/att_…-name`. */
export function storageKeyFor(attachmentId: string, fileName: string, now: Date = new Date()): string {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120);
  return `files/${dayFolder(now)}/${attachmentId}-${safeName}`;
}

/** `avatars/20261210/<owner>/<id>`, `workspace-logos/…`, `emoji/…`: the same day folder for the smaller kinds. */
export function datedKey(kind: "avatars" | "workspace-logos" | "emoji", owner: string, id: string, now: Date = new Date()): string {
  return `${kind}/${dayFolder(now)}/${owner}/${id}`;
}

export function newAttachmentId(): string {
  return `att_${randomUUID()}`;
}
