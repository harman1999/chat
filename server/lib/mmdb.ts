import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { isIP } from "node:net";

/**
 * A small reader for MaxMind DB (.mmdb) files, the format of the free DB-IP and GeoLite2 location databases
 * (https://maxmind.github.io/MaxMind-DB/). It reads from the file on demand, a page at a time, so a 130 MB
 * database does not sit in memory. Lookups happen on this machine: no address is sent anywhere.
 */

const MARKER = Buffer.from("\xAB\xCD\xEFMaxMind.com", "latin1");
const DATA_SEPARATOR = 16;
const PAGE = 64 * 1024;
const MAX_PAGES = 256;

export type MmdbValue = string | number | bigint | boolean | Buffer | MmdbValue[] | { [key: string]: MmdbValue };

interface Metadata {
  node_count: number;
  record_size: number;
  ip_version: number;
}

export class MmdbReader {
  private readonly fd: number;
  private readonly size: number;
  private readonly pages = new Map<number, Buffer>();
  private readonly meta: Metadata;
  private readonly treeSize: number;
  private readonly dataStart: number;
  private readonly ipv4Start: number;

  constructor(path: string) {
    this.fd = openSync(path, "r");
    try {
      this.size = fstatSync(this.fd).size;
      // The metadata sits at the very end, after a marker; it is at most 128 KB.
      const tailLength = Math.min(this.size, 128 * 1024 + MARKER.length);
      const tail = this.read(this.size - tailLength, tailLength);
      const at = tail.lastIndexOf(MARKER);
      if (at < 0) throw new Error("not a MaxMind DB file (no metadata marker)");
      const metadata = new Decoder((offset, length) => tail.subarray(offset, offset + length), at + MARKER.length, 0).decode().value;
      const m = metadata as Record<string, MmdbValue>;
      const nodeCount = Number(m.node_count);
      const recordSize = Number(m.record_size);
      const ipVersion = Number(m.ip_version);
      if (!(nodeCount > 0) || ![24, 28, 32].includes(recordSize) || ![4, 6].includes(ipVersion)) throw new Error("unsupported or damaged MaxMind DB file");
      this.meta = { node_count: nodeCount, record_size: recordSize, ip_version: ipVersion };
      this.treeSize = (nodeCount * recordSize * 2) / 8;
      this.dataStart = this.treeSize + DATA_SEPARATOR;
      // In an IPv6 tree, IPv4 addresses live under ::/96: walk those 96 zero bits once.
      let node = 0;
      if (ipVersion === 6) for (let i = 0; i < 96 && node < nodeCount; i += 1) node = this.record(node, 0);
      this.ipv4Start = node;
    } catch (error) {
      closeSync(this.fd);
      throw error;
    }
  }

  close(): void {
    closeSync(this.fd);
    this.pages.clear();
  }

  /** The record for an address (IPv4 or IPv6, as text), or null when the database has none. Never throws on a bad address. */
  get(address: string): MmdbValue | null {
    const bits = toBits(address, this.meta.ip_version);
    if (!bits) return null;
    let node = bits.v4 ? this.ipv4Start : 0;
    const { node_count: nodeCount } = this.meta;
    for (let i = 0; i < bits.list.length && node < nodeCount; i += 1) node = this.record(node, bits.list[i]);
    if (node === nodeCount) return null; // no data for this network
    if (node < nodeCount) return null; // ran out of bits inside the tree: damaged
    const offset = this.dataStart + (node - nodeCount - DATA_SEPARATOR);
    if (offset < this.dataStart || offset >= this.size) return null;
    return new Decoder((from, length) => this.read(from, length), offset, this.dataStart).decode().value;
  }

  private record(node: number, bit: 0 | 1): number {
    const size = this.meta.record_size;
    const base = (node * size * 2) / 8;
    const b = this.read(base, size === 28 ? 7 : size / 4);
    if (size === 24) return bit === 0 ? (b[0] << 16) | (b[1] << 8) | b[2] : (b[3] << 16) | (b[4] << 8) | b[5];
    if (size === 28) return bit === 0 ? ((b[3] & 0xf0) << 20) | (b[0] << 16) | (b[1] << 8) | b[2] : ((b[3] & 0x0f) << 24) | (b[4] << 16) | (b[5] << 8) | b[6];
    return bit === 0 ? b.readUInt32BE(0) : b.readUInt32BE(4);
  }

  /** Bytes from the file, through a small page cache. */
  private read(offset: number, length: number): Buffer {
    if (offset < 0 || length < 0 || offset + length > this.size) throw new Error("read outside the file");
    const out = Buffer.alloc(length);
    let written = 0;
    while (written < length) {
      const position = offset + written;
      const pageIndex = Math.floor(position / PAGE);
      let page = this.pages.get(pageIndex);
      if (!page) {
        const start = pageIndex * PAGE;
        page = Buffer.alloc(Math.min(PAGE, this.size - start));
        readSync(this.fd, page, 0, page.length, start);
        if (this.pages.size >= MAX_PAGES) this.pages.delete(this.pages.keys().next().value as number);
        this.pages.set(pageIndex, page);
      }
      const inPage = position - pageIndex * PAGE;
      const take = Math.min(length - written, page.length - inPage);
      page.copy(out, written, inPage, inPage + take);
      written += take;
    }
    return out;
  }
}

/** An address as a list of bits, and whether it is IPv4 (which an IPv6 tree reaches through ::/96). Null if it is not an address. */
function toBits(address: string, treeVersion: number): { list: (0 | 1)[]; v4: boolean } | null {
  let text = address.trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text);
  if (mapped) text = mapped[1];
  const version = isIP(text);
  if (version === 0) return null;
  const bytes: number[] = [];
  if (version === 4) {
    for (const part of text.split(".")) bytes.push(Number(part));
    if (treeVersion === 6) return { list: bitsOf(bytes), v4: true };
    return { list: bitsOf(bytes), v4: false };
  }
  if (treeVersion === 4) return null; // an IPv6 address cannot be in an IPv4-only database
  // IPv6: expand "::" and read eight 16-bit groups (a trailing dotted IPv4 part is two groups).
  const [head, tail] = text.split("::") as [string, string | undefined];
  const toGroups = (part: string): number[] => {
    if (!part) return [];
    const groups: number[] = [];
    for (const piece of part.split(":")) {
      if (piece.includes(".")) {
        const [a, b, c, d] = piece.split(".").map(Number);
        groups.push((a << 8) | b, (c << 8) | d);
      } else groups.push(parseInt(piece, 16));
    }
    return groups;
  };
  const first = toGroups(head);
  const last = tail === undefined ? [] : toGroups(tail);
  const groups = tail === undefined ? first : [...first, ...new Array(8 - first.length - last.length).fill(0), ...last];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  for (const g of groups) bytes.push(g >> 8, g & 0xff);
  return { list: bitsOf(bytes), v4: false };
}

function bitsOf(bytes: number[]): (0 | 1)[] {
  const list: (0 | 1)[] = [];
  for (const byte of bytes) for (let i = 7; i >= 0; i -= 1) list.push(((byte >> i) & 1) as 0 | 1);
  return list;
}

type Reader = (offset: number, length: number) => Buffer;

/** Reads the format's data section: strings, numbers, maps and lists, with pointers to shared values. */
class Decoder {
  constructor(private readonly read: Reader, private offset: number, private readonly base: number) {}

  decode(depth = 0): { value: MmdbValue } {
    if (depth > 32) throw new Error("data nested too deeply");
    const control = this.read(this.offset++, 1)[0];
    let type = control >> 5;
    if (type === 1) return { value: this.pointer(control, depth) };
    if (type === 0) type = 7 + this.read(this.offset++, 1)[0];
    let size = control & 0x1f;
    if (size === 29) size = 29 + this.read(this.offset++, 1)[0];
    else if (size === 30) { const b = this.read(this.offset, 2); this.offset += 2; size = 285 + b.readUInt16BE(0); }
    else if (size === 31) { const b = this.read(this.offset, 3); this.offset += 3; size = 65821 + ((b[0] << 16) | (b[1] << 8) | b[2]); }
    return { value: this.value(type, size, depth) };
  }

  private pointer(control: number, depth: number): MmdbValue {
    const kind = (control >> 3) & 3;
    const low = control & 7;
    let target: number;
    if (kind === 0) target = (low << 8) | this.read(this.offset++, 1)[0];
    else if (kind === 1) { const b = this.read(this.offset, 2); this.offset += 2; target = ((low << 16) | (b[0] << 8) | b[1]) + 2048; }
    else if (kind === 2) { const b = this.read(this.offset, 3); this.offset += 3; target = ((low << 24) | (b[0] << 16) | (b[1] << 8) | b[2]) + 526336; }
    else { const b = this.read(this.offset, 4); this.offset += 4; target = b.readUInt32BE(0); }
    const after = this.offset;
    this.offset = this.base + target;
    const value = this.decode(depth + 1).value;
    this.offset = after;
    return value;
  }

  private value(type: number, size: number, depth: number): MmdbValue {
    switch (type) {
      case 2: { const b = this.take(size); return b.toString("utf8"); }
      case 3: return this.take(8).readDoubleBE(0);
      case 15: return this.take(4).readFloatBE(0);
      case 4: return this.take(size);
      case 5: case 6: case 9: case 10: { const b = this.take(size); let n = BigInt(0); for (const byte of b) n = (n << BigInt(8)) | BigInt(byte); return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n; }
      case 8: { const b = this.take(size); if (b.length === 0) return 0; let n = 0; for (const byte of b) n = (n << 8) | byte; return b.length === 4 ? n | 0 : n; }
      case 7: {
        const map: { [key: string]: MmdbValue } = {};
        for (let i = 0; i < size; i += 1) {
          const key = this.decode(depth + 1).value;
          map[String(key)] = this.decode(depth + 1).value;
        }
        return map;
      }
      case 11: { const list: MmdbValue[] = []; for (let i = 0; i < size; i += 1) list.push(this.decode(depth + 1).value); return list; }
      case 14: return size !== 0;
      default: throw new Error(`unknown data type ${type}`);
    }
  }

  private take(length: number): Buffer {
    const b = this.read(this.offset, length);
    this.offset += length;
    return b;
  }
}
