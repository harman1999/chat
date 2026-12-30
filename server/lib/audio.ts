export type AudioMime = "audio/webm" | "audio/ogg" | "audio/wav" | "audio/mp4" | "audio/mpeg";

/**
 * The container formats a recorded or uploaded voice message may be, by their first bytes — never by
 * what the uploader declared. Covers what browsers' `MediaRecorder` actually produces (WebM/Opus in
 * Chrome and Firefox, MP4/AAC in Safari) plus the common audio file formats someone might upload directly.
 */
export function sniffAudio(data: Buffer): AudioMime | null {
  if (data.length >= 4 && data.readUInt32BE(0) === 0x1a45dfa3) return "audio/webm"; // EBML (Matroska/WebM) header
  if (data.length >= 4 && data.toString("latin1", 0, 4) === "OggS") return "audio/ogg";
  if (data.length >= 12 && data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WAVE") return "audio/wav";
  if (data.length >= 8 && data.toString("latin1", 4, 8) === "ftyp") return "audio/mp4";
  if (data.length >= 3 && data.toString("latin1", 0, 3) === "ID3") return "audio/mpeg";
  if (data.length >= 2 && data[0] === 0xff && (data[1] & 0xe0) === 0xe0) return "audio/mpeg"; // an MPEG audio frame sync
  return null;
}
