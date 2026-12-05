import { describe, expect, it } from "vitest";
import { allowedPushHost, validPushEndpoint, validSubscriptionKeys } from "@server/lib/push";
import { shouldPush } from "@server/lib/notify-push";
import type { EmailTarget } from "@server/repo/notifications";

describe("which push endpoints are accepted (so a subscription cannot aim the server at internal addresses)", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc123",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://web.push.apple.com/QGx8abc",
    "https://wns2-par02p.notify.windows.com/w/?token=xyz",
  ])("accepts a real push service: %s", (endpoint) => {
    expect(validPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/abc", // not https
    "https://localhost/push",
    "https://127.0.0.1/push",
    "https://10.0.0.5/push",
    "https://169.254.169.254/latest/meta-data/", // cloud metadata
    "https://[::1]/push",
    "https://internal.corp.example/push",
    "https://fcm.googleapis.com.evil.example/push", // a look-alike
    "https://evilfcm.googleapis.com.example.org/push",
    "https://xfcm.googleapis.com.attacker.example/x", // starts like a push host
    "https://user:pass@fcm.googleapis.com/x",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "not a url",
    `https://fcm.googleapis.com/${"a".repeat(1100)}`,
  ])("refuses %s", (endpoint) => {
    expect(validPushEndpoint(endpoint)).toBe(false);
  });

  it("matches subdomains and exact hosts only, and the operator can add a host", () => {
    expect(allowedPushHost("fcm.googleapis.com")).toBe(true);
    expect(allowedPushHost("FCM.GOOGLEAPIS.COM")).toBe(true);
    expect(allowedPushHost("a.b.push.services.mozilla.com")).toBe(true);
    expect(allowedPushHost("googleapis.com")).toBe(false);
    expect(allowedPushHost("xnotify.windows.com")).toBe(false);
    expect(allowedPushHost("push.mycompany.example", ["push.mycompany.example"])).toBe(true);
    expect(allowedPushHost("push.mycompany.example", [])).toBe(false);
  });
});

describe("subscription keys must look like what a browser makes", () => {
  const p256dh = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM"; // 87 chars
  const auth = "tBHItJI5svbpez7KI4CCXg"; // 22 chars
  it("accepts a real-looking pair", () => {
    expect(validSubscriptionKeys(p256dh, auth)).toBe(true);
  });
  it("refuses empty, short, long and odd-character keys", () => {
    for (const [a, b] of [["", auth], [p256dh, ""], ["short", auth], [p256dh, "x"], [p256dh + "A".repeat(50), auth], [p256dh.replace("B", "!"), auth], [p256dh, auth + "=="]]) {
      expect(validSubscriptionKeys(a, b)).toBe(false);
    }
  });
});

describe("who gets a push", () => {
  const target = (over: Partial<EmailTarget> = {}): EmailTarget => ({ userId: "u1", email: "a@b.c", name: "A", presence: "away", timezone: "UTC", notifications: {}, ...over });
  const noon = new Date("2026-12-05T12:00:00Z");

  it("pushes a direct message by default and a mention by default", () => {
    expect(shouldPush(target(), "direct", noon)).toBe(true);
    expect(shouldPush(target(), "mention", noon)).toBe(true);
  });
  it("does not push to someone on Do not disturb, or inside their quiet hours", () => {
    expect(shouldPush(target({ presence: "dnd" }), "direct", noon)).toBe(false);
    expect(shouldPush(target({ notifications: { doNotDisturb: { enabled: true, from: "09:00", to: "17:00" } } }), "mention", noon)).toBe(false);
    expect(shouldPush(target({ notifications: { doNotDisturb: { enabled: true, from: "20:00", to: "08:00" } } }), "mention", noon)).toBe(true);
  });
  it("follows their levels: nothing for channels, mentions-only for direct messages", () => {
    expect(shouldPush(target({ notifications: { channelLevel: "none" } }), "mention", noon)).toBe(false);
    expect(shouldPush(target({ notifications: { directMessages: "mentions" } }), "direct", noon)).toBe(false);
  });
  it("still pushes when they are online: the app's service worker stays quiet if a window is open", () => {
    expect(shouldPush(target({ presence: "online" }), "direct", noon)).toBe(true);
  });
});
