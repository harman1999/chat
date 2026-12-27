import { describe, expect, it } from "vitest";
import {
  createUserSchema,
  loginSchema,
  preferencesSchema,
  systemSettingsSchema,
  twoFactorConfirmSchema,
  twoFactorVerifySchema,
} from "@server/lib/schemas";
import { defaultPreferences } from "@/config";

describe("sign-in input", () => {
  it("defaults 'remember me' to on, and takes only a real boolean", () => {
    expect(loginSchema.parse({ email: "a@b.co", password: "x" }).remember).toBe(true);
    expect(loginSchema.parse({ email: "a@b.co", password: "x", remember: false }).remember).toBe(false);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "x", remember: "yes" }).success).toBe(false);
  });

  it("does not disclose a password policy on sign-in, but bounds the length", () => {
    expect(loginSchema.safeParse({ email: "a@b.co", password: "x" }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "x".repeat(513) }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "not an email", password: "x" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "a@", password: "x" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "a)(uid=*", password: "x" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "j.smith-2", password: "x" }).success).toBe(true); // a directory username
  });
});

describe("account creation", () => {
  it("requires a 12-character password", () => {
    const base = { email: "A@B.CO", fullName: "Ada" };
    expect(createUserSchema.safeParse({ ...base, password: "short-pw" }).success).toBe(false);
    const ok = createUserSchema.parse({ ...base, password: "long-enough-pw" });
    expect(ok.email).toBe("a@b.co"); // normalised
  });
});

describe("saved preferences", () => {
  const withColours = (sidebarColor: unknown, topbarColor: unknown) => ({
    ...defaultPreferences,
    appearance: { sidebarColor, topbarColor },
  });

  it("takes valid colours and null", () => {
    expect(preferencesSchema.safeParse(withColours("#1e3a8a", null)).success).toBe(true);
    expect(preferencesSchema.safeParse(withColours(null, null)).success).toBe(true);
  });

  it.each([
    "red", "#fff", "url(javascript:alert(1))", "expression(alert(1))", "#abcdef;position:fixed", "var(--x)",
    "rgb(1,2,3)", "#12345g", "", " #abcdef", "javascript:alert(1)", "#abcdef\u0000",
  ])("refuses the hostile colour %j", (value) => {
    expect(preferencesSchema.safeParse(withColours(value, null)).success).toBe(false);
    expect(preferencesSchema.safeParse(withColours(null, value)).success).toBe(false);
  });

  it("drops keys it does not know about, so nothing else can be stored", () => {
    const parsed = preferencesSchema.parse({ ...defaultPreferences, isAdmin: true, role: "owner" });
    expect(parsed).not.toHaveProperty("isAdmin");
    expect(parsed).not.toHaveProperty("role");
  });
});

describe("workspace settings", () => {
  it("takes the two-factor requirement as a boolean only", () => {
    expect(systemSettingsSchema.safeParse({ twoFactorRequired: true }).success).toBe(true);
    expect(systemSettingsSchema.safeParse({ twoFactorRequired: "true" }).success).toBe(false);
  });

  it("will not set retention to a few days (deleting is permanent)", () => {
    expect(systemSettingsSchema.safeParse({ messageRetentionDays: 1 }).success).toBe(false);
    expect(systemSettingsSchema.safeParse({ messageRetentionDays: 29 }).success).toBe(false);
    expect(systemSettingsSchema.safeParse({ messageRetentionDays: 30 }).success).toBe(true);
    expect(systemSettingsSchema.safeParse({ messageRetentionDays: 0 }).success).toBe(true);
    expect(systemSettingsSchema.safeParse({ messageRetentionDays: null }).success).toBe(true);
  });

  it("limits the session length to a sane range", () => {
    expect(systemSettingsSchema.safeParse({ sessionTimeoutMinutes: 4 }).success).toBe(false);
    expect(systemSettingsSchema.safeParse({ sessionTimeoutMinutes: 525_601 }).success).toBe(false);
    expect(systemSettingsSchema.safeParse({ sessionTimeoutMinutes: 5 }).success).toBe(true);
    expect(systemSettingsSchema.safeParse({ sessionIdleMinutes: 0 }).success).toBe(false);
    expect(systemSettingsSchema.safeParse({ sessionIdleMinutes: 1 }).success).toBe(true);
    expect(systemSettingsSchema.safeParse({ sessionTimeoutHours: 0 }).success).toBe(false);
    expect(systemSettingsSchema.safeParse({ sessionTimeoutHours: 8761 }).success).toBe(false);
    expect(systemSettingsSchema.safeParse({ sessionTimeoutHours: 24 }).success).toBe(true);
  });
});

describe("two-factor input", () => {
  it("bounds the challenge and the code", () => {
    expect(twoFactorVerifySchema.safeParse({ challenge: "c", code: "123456" }).success).toBe(true);
    expect(twoFactorVerifySchema.safeParse({ challenge: "", code: "123456" }).success).toBe(false);
    expect(twoFactorVerifySchema.safeParse({ challenge: "c", code: "1".repeat(33) }).success).toBe(false);
    expect(twoFactorConfirmSchema.safeParse({ password: "p", code: "123456" }).success).toBe(true);
    expect(twoFactorConfirmSchema.safeParse({ code: "123456" }).success).toBe(false);
  });
});
