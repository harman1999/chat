import { writeFileSync } from "node:fs";

/** Makes small MaxMind DB files for tests (not for production use). */

export type V = string | number | boolean | V[] | { [key: string]: V } | { pointer: number };

function control(type: number, size: number): Buffer {
  const extended = type > 7;
  const first = (extended ? 0 : type) << 5;
  const head: number[] = [];
  let sizeBytes: number[] = [];
  if (size < 29) head.push(first | size);
  else if (size < 285) { head.push(first | 29); sizeBytes = [size - 29]; }
  else if (size < 65821) { head.push(first | 30); const n = size - 285; sizeBytes = [n >> 8, n & 255]; }
  else { head.push(first | 31); const n = size - 65821; sizeBytes = [n >> 16, (n >> 8) & 255, n & 255]; }
  return Buffer.from([...head, ...(extended ? [type - 7] : []), ...sizeBytes]);
}

export function encode(value: V): Buffer {
  if (typeof value === "string") { const b = Buffer.from(value, "utf8"); return Buffer.concat([control(2, b.length), b]); }
  if (typeof value === "boolean") return control(14, value ? 1 : 0);
  if (typeof value === "number") {
    if (!Number.isInteger(value)) { const b = Buffer.alloc(8); b.writeDoubleBE(value); return Buffer.concat([control(3, 8), b]); }
    const b = Buffer.alloc(4); b.writeUInt32BE(value);
    const bytes = [...b]; while (bytes.length > 0 && bytes[0] === 0) bytes.shift();
    return Buffer.concat([control(value > 0xffff ? 6 : 5, bytes.length), Buffer.from(bytes)]);
  }
  if (Array.isArray(value)) return Buffer.concat([control(11, value.length), ...value.map(encode)]);
  if ("pointer" in value && typeof value.pointer === "number" && Object.keys(value).length === 1) {
    const at = value.pointer;
    if (at < 2048) return Buffer.from([0x20 | ((at >> 8) & 7), at & 255]);
    const n = at - 2048; // up to 3 bytes of value
    return Buffer.from([0x28 | ((n >> 16) & 7), (n >> 8) & 255, n & 255]);
  }
  const entries = Object.entries(value as Record<string, V>);
  return Buffer.concat([control(7, entries.length), ...entries.flatMap(([k, v]) => [encode(k), encode(v)])]);
}

interface Node { left: number | { data: number } | null; right: number | { data: number } | null }

/** `networks`: IPv4 or IPv6 CIDRs with their records. Records may share the "shared" values at the front of the data section. */
export function writeDb(path: string, options: { networks: { cidr: string; record: V }[]; recordSize?: 24 | 28 | 32; shared?: V[] }): void {
  const recordSize = options.recordSize ?? 24;
  const dataParts: Buffer[] = [];
  let dataLength = 0;
  const add = (value: V) => { const b = encode(value); const at = dataLength; dataParts.push(b); dataLength += b.length; return at; };
  for (const shared of options.shared ?? []) add(shared);

  const nodes: Node[] = [{ left: null, right: null }];
  const prefix = (cidr: string) => (cidr.includes(":") ? 0 : 96) + Number(cidr.split("/")[1]);
  for (const { cidr, record } of [...options.networks].sort((x, y) => prefix(x.cidr) - prefix(y.cidr))) {
    const [address, lengthText] = cidr.split("/");
    const bits: number[] = [];
    if (address.includes(":")) {
      const [h, t] = address.split("::");
      const hg = h ? h.split(":").map((g) => parseInt(g, 16)) : [];
      const tg = t ? t.split(":").map((g) => parseInt(g, 16)) : [];
      const groups = [...hg, ...new Array(8 - hg.length - tg.length).fill(0), ...tg];
      for (const g of groups) for (let i = 15; i >= 0; i -= 1) bits.push((g >> i) & 1);
    } else {
      for (let i = 0; i < 96; i += 1) bits.push(0); // IPv4 lives under ::/96 in an IPv6 tree
      for (const part of address.split(".")) for (let i = 7; i >= 0; i -= 1) bits.push((Number(part) >> i) & 1);
    }
    const length = address.includes(":") ? Number(lengthText) : 96 + Number(lengthText);
    const dataAt = add(record);
    let node = 0;
    for (let i = 0; i < length; i += 1) {
      const side = bits[i] === 0 ? "left" : "right";
      if (i === length - 1) { nodes[node][side] = { data: dataAt }; break; }
      let next = nodes[node][side];
      if (typeof next !== "number") {
        // A broader network already covers this branch: its data stays on both sides of the new, more specific node.
        nodes.push({ left: next, right: next });
        next = nodes.length - 1;
        nodes[node][side] = next;
      }
      node = next;
    }
  }

  const count = nodes.length;
  const ref = (r: Node["left"]) => (r === null ? count : typeof r === "number" ? r : count + 16 + r.data);
  const tree = Buffer.alloc((count * recordSize * 2) / 8);
  nodes.forEach((n, i) => {
    const l = ref(n.left), r = ref(n.right);
    const at = (i * recordSize * 2) / 8;
    if (recordSize === 24) { tree.writeUIntBE(l, at, 3); tree.writeUIntBE(r, at + 3, 3); }
    else if (recordSize === 28) { tree[at] = (l >> 16) & 255; tree[at + 1] = (l >> 8) & 255; tree[at + 2] = l & 255; tree[at + 3] = (((l >> 24) & 15) << 4) | ((r >> 24) & 15); tree[at + 4] = (r >> 16) & 255; tree[at + 5] = (r >> 8) & 255; tree[at + 6] = r & 255; }
    else { tree.writeUInt32BE(l, at); tree.writeUInt32BE(r, at + 4); }
  });
  const meta = encode({ node_count: count, record_size: recordSize, ip_version: 6, binary_format_major_version: 2, binary_format_minor_version: 0, build_epoch: 1_700_000_000, database_type: "Test-City", languages: ["en"], description: { en: "test" } });
  writeFileSync(path, Buffer.concat([tree, Buffer.alloc(16), ...dataParts, Buffer.from("\xAB\xCD\xEFMaxMind.com", "latin1"), meta]));
}
