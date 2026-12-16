import { afterEach, describe, expect, it, vi } from "vitest";

async function withHops(hops: string | undefined) {
  vi.resetModules();
  if (hops === undefined) delete process.env.TRUSTED_PROXY_HOPS;
  else process.env.TRUSTED_PROXY_HOPS = hops;
  return (await import("@server/lib/client-ip")).clientIpFromHeaders;
}
const headers = (forwarded: string) => new Headers({ "x-forwarded-for": forwarded });

describe("client address behind proxies", () => {
  afterEach(() => {
    delete process.env.TRUSTED_PROXY_HOPS;
    vi.resetModules();
  });

  it("ignores X-Forwarded-For entirely when no proxy is trusted", async () => {
    const ip = await withHops("0");
    expect(ip(headers("6.6.6.6"))).toBeNull();
  });

  it("takes the entry the one trusted proxy added — the LAST, not the client's first", async () => {
    const ip = await withHops("1");
    expect(ip(headers("203.0.113.9"))).toBe("203.0.113.9");
    // a client prepending a made-up address must not be believed
    expect(ip(headers("6.6.6.6, 203.0.113.9"))).toBe("203.0.113.9");
  });

  it("counts back from the right by the number of proxies", async () => {
    const ip = await withHops("2");
    expect(ip(headers("6.6.6.6, 203.0.113.9, 10.0.0.2"))).toBe("203.0.113.9");
  });

  it("gives null when there are fewer entries than proxies, or no header", async () => {
    const ip = await withHops("3");
    expect(ip(headers("1.1.1.1"))).toBeNull();
    expect(ip(new Headers())).toBeNull();
  });
});
