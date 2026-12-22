import { adminRepo } from "../repo/admin";
import { MAX_UPLOAD_MB } from "../../src/lib/upload-limit";

/**
 * Which uploads a workspace refuses, beyond what the scanner finds.
 *
 * "Block executable files" (Administration → File storage, on by default): programs and
 * scripts people tend to run by double-clicking. Refused by name at the start of an upload and
 * again by the first bytes of the file, so renaming `setup.exe` to `notes.txt` does not get it through.
 */
const EXECUTABLE_EXTENSIONS = new Set([
  "exe", "msi", "bat", "cmd", "com", "scr", "pif", "cpl", "dll", "sys", "vbs", "vbe", "wsf", "wsh", "ps1", "psm1", "hta", "lnk",
  "sh", "bash", "zsh", "csh", "run", "elf", "jar", "apk", "app", "dmg", "pkg", "deb", "rpm",
]);

export function hasExecutableName(fileName: string): boolean {
  // What Windows makes of the name: trailing dots and spaces are dropped ("invoice.hta." is "invoice.hta") and a ":stream"
  // suffix is not part of the extension.
  const name = fileName.split(":")[0].replace(/[. \t]+$/, "").toLowerCase();
  const extension = name.split(".").pop() ?? "";
  return name.includes(".") && EXECUTABLE_EXTENSIONS.has(extension);
}

/** Windows (MZ), Linux (ELF), macOS (Mach-O, including universal binaries) and `#!` scripts, by their first bytes. */
export function looksExecutable(data: Buffer): boolean {
  if (data.length < 4) return false;
  if (data[0] === 0x4d && data[1] === 0x5a) return true; // MZ
  if (data.readUInt32BE(0) === 0x7f454c46) return true; // \x7fELF
  const magic = data.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return true; // Mach-O
  if (data[0] === 0x23 && data[1] === 0x21) return true; // #!
  return false;
}

/** The workspace's setting; blocking is on unless an administrator switched it off. */
/** The largest file this workspace takes, in bytes: its "maximum upload" setting, never above the most the server reads (see src/lib/upload-limit.ts). */
export async function uploadLimitBytes(workspaceId: string): Promise<number> {
  const configured = Number((await adminRepo.settings(workspaceId)).maxUploadMb);
  return Math.min(Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 50, MAX_UPLOAD_MB) * 1024 * 1024;
}

export async function blocksExecutables(workspaceId: string): Promise<boolean> {
  const settings = await adminRepo.settings(workspaceId);
  return settings.blockExecutableUploads !== false;
}

export const BLOCKED_TYPE_MESSAGE = "Programs and scripts can't be uploaded here. (An administrator can allow them in Administration → File storage.)";
