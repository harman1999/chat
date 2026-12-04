import { describe, expect, it } from "vitest";
import { isPrivateAddress } from "@server/lib/outbound";

describe("private-address guard (what a webhook or SSO URL may not reach)", () => {
  it.each([
    "127.0.0.1", "127.8.9.10", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255",
    "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fd00::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.1.2.3", "::ffff:169.254.169.254",
  ])("blocks %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.15.0.1", "172.32.0.1", "100.63.255.255", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "allows %s",
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );

  it("treats anything that is not an address as unsafe", () => {
    for (const value of ["", "localhost", "example.com", "1.2.3", "999.1.1.1", "0x7f.0.0.1", "2130706433"]) {
      expect(isPrivateAddress(value)).toBe(true);
    }
  });
});
