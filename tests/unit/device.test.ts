import { describe, expect, it } from "vitest";
import { describeDevice } from "@server/lib/device";

const CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const CHROME_WIN_NEWER = CHROME_WIN.replace("120.0.0.0", "131.0.0.0");
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const EDGE_WIN = CHROME_WIN + " Edg/120.0.0.0";

describe("describeDevice", () => {
  it("names the browser and the system", () => {
    expect(describeDevice(CHROME_WIN).label).toBe("Chrome on Windows");
    expect(describeDevice(FIREFOX_LINUX).label).toBe("Firefox on Linux");
    expect(describeDevice(SAFARI_IPHONE).label).toBe("Safari on iOS");
    expect(describeDevice(EDGE_WIN).label).toBe("Edge on Windows");
  });

  it("does not call a browser update a new device", () => {
    expect(describeDevice(CHROME_WIN_NEWER).fingerprint).toBe(describeDevice(CHROME_WIN).fingerprint);
  });

  it("tells genuinely different devices apart", () => {
    const prints = [CHROME_WIN, FIREFOX_LINUX, SAFARI_IPHONE, EDGE_WIN].map((ua) => describeDevice(ua).fingerprint);
    expect(new Set(prints).size).toBe(4);
  });

  it("copes with nothing useful", () => {
    expect(describeDevice("").label).toBe("an unknown browser on an unknown system");
    expect(describeDevice("curl/8.0").fingerprint).toMatch(/^[0-9a-f]{32}$/);
  });
});
