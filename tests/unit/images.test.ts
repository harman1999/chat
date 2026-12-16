import { describe, expect, it } from "vitest";
import { sniffImage } from "@server/lib/images";

const bytes = (...values: number[]) => Buffer.from(values);

describe("image detection by content, never by the claimed type", () => {
  it("recognises PNG, JPEG and WebP from their opening bytes", () => {
    expect(sniffImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe("image/png");
    expect(sniffImage(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffImage(Buffer.concat([Buffer.from("RIFF"), bytes(0, 0, 0, 0), Buffer.from("WEBP")]))).toBe("image/webp");
  });

  it("refuses everything a browser could run as a page", () => {
    for (const body of [
      "<html><script>alert(1)</script></html>",
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
      "<?xml version='1.0'?><svg/>",
      "GIF89a", // GIF is servable elsewhere, but not accepted as a logo/avatar
      "",
      "plain text",
    ]) {
      expect(sniffImage(Buffer.from(body))).toBeNull();
    }
  });

  it("is not fooled by a short or truncated header", () => {
    expect(sniffImage(bytes(0x89, 0x50, 0x4e))).toBeNull();
    expect(sniffImage(bytes(0xff, 0xd8))).toBeNull();
    expect(sniffImage(Buffer.from("RIFF....WEB"))).toBeNull();
  });
});
