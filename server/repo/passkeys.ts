import { query, queryOne } from "../db/client";

export interface PasskeyRow {
  id: string;
  user_id: string;
  public_key: Buffer;
  counter: string;
  transports: string[];
  device_type: string;
  backed_up: boolean;
  name: string;
  created_at: Date;
  last_used_at: Date | null;
}

/** What the person sees of a passkey: never the key itself. */
export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** A passkey that syncs between a person's devices (iCloud Keychain, Google Password Manager…) rather than one device. */
  synced: boolean;
}

const summary = (row: PasskeyRow): PasskeySummary => ({
  id: row.id,
  name: row.name,
  createdAt: row.created_at.toISOString(),
  lastUsedAt: row.last_used_at?.toISOString() ?? null,
  synced: row.device_type === "multiDevice",
});

export const passkeysRepo = {
  async list(userId: string): Promise<PasskeySummary[]> {
    const rows = await query<PasskeyRow>(`SELECT * FROM user_passkeys WHERE user_id = $1 ORDER BY created_at`, [userId]);
    return rows.map(summary);
  },

  /** Ids and transports, for asking the browser which keys to offer. */
  async credentialsFor(userId: string): Promise<{ id: string; transports: string[] }[]> {
    const rows = await query<{ id: string; transports: string[] }>(`SELECT id, transports FROM user_passkeys WHERE user_id = $1`, [userId]);
    return rows;
  },

  async count(userId: string): Promise<number> {
    const row = await queryOne<{ n: string }>(`SELECT count(*) AS n FROM user_passkeys WHERE user_id = $1`, [userId]);
    return Number(row?.n ?? 0);
  },

  async find(credentialId: string): Promise<PasskeyRow | null> {
    return queryOne<PasskeyRow>(`SELECT * FROM user_passkeys WHERE id = $1`, [credentialId]);
  },

  async add(input: {
    id: string;
    userId: string;
    publicKey: Uint8Array;
    counter: number;
    transports: string[];
    deviceType: string;
    backedUp: boolean;
    name: string;
  }): Promise<boolean> {
    const rows = await query<{ id: string }>(
      `INSERT INTO user_passkeys (id, user_id, public_key, counter, transports, device_type, backed_up, name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [input.id, input.userId, Buffer.from(input.publicKey), input.counter, input.transports, input.deviceType, input.backedUp, input.name],
    );
    return rows.length > 0;
  },

  /** Records a successful use. The counter only ever moves forward. */
  async used(credentialId: string, counter: number): Promise<void> {
    await query(`UPDATE user_passkeys SET counter = GREATEST(counter, $2), last_used_at = now() WHERE id = $1`, [credentialId, counter]);
  },

  async rename(userId: string, credentialId: string, name: string): Promise<boolean> {
    const rows = await query<{ id: string }>(`UPDATE user_passkeys SET name = $3 WHERE id = $1 AND user_id = $2 RETURNING id`, [credentialId, userId, name]);
    return rows.length > 0;
  },

  async remove(userId: string, credentialId: string): Promise<boolean> {
    const rows = await query<{ id: string }>(`DELETE FROM user_passkeys WHERE id = $1 AND user_id = $2 RETURNING id`, [credentialId, userId]);
    return rows.length > 0;
  },

  async removeAll(userId: string): Promise<void> {
    await query(`DELETE FROM user_passkeys WHERE user_id = $1`, [userId]);
  },
};
