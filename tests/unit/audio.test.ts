import { describe, expect, it } from "vitest";
import { sniffAudio } from "@server/lib/audio";

const bytes = (...values: number[]) => Buffer.from(values);

describe("audio detection by content, never by the claimed type", () => {
  it("recognises WebM/Opus, Ogg, WAV, MP4/AAC and MP3 from their opening bytes", () => {
    expect(sniffAudio(bytes(0x1a, 0x45, 0xdf, 0xa3, 0, 0))).toBe("audio/webm"); // what Chrome/Firefox MediaRecorder produces
    expect(sniffAudio(Buffer.from("OggS\0\0\0\0"))).toBe("audio/ogg");
    expect(sniffAudio(Buffer.concat([Buffer.from("RIFF"), bytes(0, 0, 0, 0), Buffer.from("WAVE")]))).toBe("audio/wav");
    expect(sniffAudio(Buffer.concat([bytes(0, 0, 0, 0x20), Buffer.from("ftypM4A ")]))).toBe("audio/mp4"); // Safari's MediaRecorder
    expect(sniffAudio(Buffer.from("ID3\x03\x00\x00\x00"))).toBe("audio/mpeg");
    expect(sniffAudio(bytes(0xff, 0xfb, 0x90, 0x00))).toBe("audio/mpeg"); // a bare MPEG frame sync, no ID3 tag
  });

  it("refuses everything that is not a real audio container", () => {
    for (const body of [
      "<html><script>alert(1)</script></html>",
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
      "",
      "plain text",
      "RIFF....WEBP", // a RIFF container, but not WAVE
    ]) {
      expect(sniffAudio(Buffer.from(body))).toBeNull();
    }
  });

  it("is not fooled by a short or truncated header", () => {
    expect(sniffAudio(bytes(0x1a, 0x45, 0xdf))).toBeNull(); // one byte short of the EBML signature
    expect(sniffAudio(Buffer.from("RIFF....WAV"))).toBeNull(); // "WAVE" cut short
    expect(sniffAudio(bytes(0xff))).toBeNull();
  });
});
