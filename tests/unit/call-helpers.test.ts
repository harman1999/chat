import { describe, expect, it } from "vitest";
import { isPolite, streamKind } from "../../src/services/callService";

describe("isPolite", () => {
  it("is true for exactly one of any two people, so a clash is always settled", () => {
    expect(isPolite("a", "b")).toBe(false);
    expect(isPolite("b", "a")).toBe(true);
    for (const [x, y] of [["u_1", "u_2"], ["zz", "aa"], ["same-prefix-1", "same-prefix-2"]]) expect(isPolite(x, y)).not.toBe(isPolite(y, x));
  });
});

describe("streamKind", () => {
  const stream = (audio: number, video: number) => ({ getAudioTracks: () => new Array(audio), getVideoTracks: () => new Array(video) }) as unknown as MediaStream;
  it("calls a stream with sound a camera, and one with only pictures a screen", () => {
    expect(streamKind(stream(1, 0))).toBe("camera");
    expect(streamKind(stream(1, 1))).toBe("camera");
    expect(streamKind(stream(0, 1))).toBe("screen");
  });
});
