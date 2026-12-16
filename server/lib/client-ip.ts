import { env } from "../env";

/**
 * The address a request really came from, as far as it can be known.
 *
 * X-Forwarded-For is a list each proxy appends to, and the client may have put
 * anything at the front of it, so the leftmost entry is attacker-chosen. Taking
 * it let one caller rotate made-up addresses to dodge every per-address limit
 * and to write false addresses into the audit log. The trustworthy entry is the
 * one the outermost proxy of ours added: counted from the right by the number of
 * proxies configured. With none configured the header is not used at all.
 */
export function clientIpFromHeaders(headers: Headers): string | null {
  const hops = env.trustedProxyHops;
  if (hops === 0) return null;
  const entries = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return entries[entries.length - hops] ?? null;
}

/**
 * The name a caller is counted under in a per-address limit. An IPv4 address is itself. An IPv6 address is its /64: whoever has an
 * IPv6 connection has at least a /64 (usually a /56 or /48) and can use any address in it, so counting each address separately
 * would give one caller billions of fresh, empty buckets. (The address kept in the audit log and in sessions stays whole.)
 */
export function limitKeyFor(ip: string): string {
  if (!ip.includes(":")) return ip;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip); // an IPv4 address carried in IPv6 form
  if (mapped) return mapped[1];
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back] : front;
  return `${groups.slice(0, 4).map((group) => group.padStart(4, "0")).join(":")}::/64`;
}
