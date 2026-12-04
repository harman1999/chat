import { describe, expect, it } from "vitest";
import { inviteEmail, messageEmail, passwordResetEmail, securityNoticeEmail } from "@server/lib/mail-templates";

const EVIL = `<script>alert(1)</script><img src=x onerror=alert(2)>"'&`;

describe("emails built from other people's words", () => {
  it("escape names, workspace names and device labels in the HTML part", () => {
    const mail = securityNoticeEmail({
      to: "a@b.co",
      name: EVIL,
      workspaceName: EVIL,
      subject: "s",
      heading: EVIL,
      lines: [EVIL],
      details: [[EVIL, EVIL]],
      advice: EVIL,
      action: { label: "Go", url: "https://example.com/?a=1&b=2" },
    });
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain("&lt;script&gt;");
    expect(mail.html).toContain("&amp;b=2"); // the link's own ampersand is encoded too
  });

  it("escape the message preview and the names in notification email", () => {
    const mail = messageEmail({
      to: "a@b.co", name: EVIL, actorName: EVIL, channelLabel: "#general", preview: EVIL,
      url: "https://example.com/", settingsUrl: "https://example.com/settings",
    });
    expect(mail.html).not.toMatch(/<script|<img/);
  });

  it("escape the inviter and workspace in an invitation", () => {
    const mail = inviteEmail({ to: "a@b.co", inviterName: EVIL, workspaceName: EVIL, url: "https://example.com/join/x", days: 7 });
    expect(mail.html).not.toMatch(/<script|<img/);
  });

  it("never put a password or a token in a security notice beyond the one reset link", () => {
    const mail = securityNoticeEmail({
      to: "a@b.co", name: "Ada", workspaceName: "Acme", subject: "s", heading: "h", lines: ["x"], advice: "y",
      action: { label: "Reset your password", url: "https://chat.example.com/forgot-password" },
    });
    expect(mail.text).toContain("https://chat.example.com/forgot-password");
    expect(mail.text).not.toMatch(/token=/);
    expect(mail.text).toContain("cannot be turned off");
  });

  it("states the reset link's lifetime and that it works once", () => {
    const mail = passwordResetEmail({ to: "a@b.co", name: "Ada", workspaceName: "Acme", url: "https://x/reset?token=t", minutes: 30 });
    expect(mail.text).toMatch(/30 minutes/);
    expect(mail.text).toMatch(/once/);
  });
});
