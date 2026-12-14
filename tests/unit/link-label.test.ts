import { describe, expect, it } from "vitest";
import { misleadingLinkHost } from "@/lib/message-format";

describe("a labelled link that shows one address and goes to another", () => {
  it("names the real host when the label looks like a different address", () => {
    expect(misleadingLinkHost("https://bank.example.com/login", "https://evil.example.net/x")).toBe("evil.example.net");
    expect(misleadingLinkHost("bank.example.com", "https://evil.example.net/")).toBe("evil.example.net");
    expect(misleadingLinkHost("www.bank.com", "https://bank.com.evil.net/")).toBe("bank.com.evil.net");
  });
  it("says nothing when the label is words, or the same host (www. aside)", () => {
    expect(misleadingLinkHost("our handbook", "https://evil.example.net/")).toBeNull();
    expect(misleadingLinkHost("Read this: https://x.test", "https://evil.example.net/")).toBeNull();
    expect(misleadingLinkHost("https://docs.example.com/guide", "https://docs.example.com/other")).toBeNull();
    expect(misleadingLinkHost("www.example.com", "https://example.com/")).toBeNull();
  });
  it("copes with an address it cannot read", () => {
    expect(misleadingLinkHost("bank.example.com", "not a url")).toBeNull();
  });
});
