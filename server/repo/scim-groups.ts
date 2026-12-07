import { randomUUID } from "node:crypto";
import { query, queryOne, transaction } from "../db/client";
import { audit } from "../lib/audit";
import { SCHEMA, type ScimFilter, type GroupOperation } from "../lib/scim";
import { teamsRepo } from "./teams";

export interface ScimGroupRow {
  id: string;
  name: string;
  external_id: string | null;
  created_at: Date;
  updated_at: Date;
  members: { value: string; display: string }[];
}

export function groupResource(row: ScimGroupRow, baseUrl: string) {
  return {
    schemas: [SCHEMA.group],
    id: row.id,
    ...(row.external_id ? { externalId: row.external_id } : {}),
    displayName: row.name,
    members: row.members.map((m) => ({ value: m.value, display: m.display, $ref: `${baseUrl}/Users/${m.value}` })),
    meta: { resourceType: "Group", created: row.created_at.toISOString(), lastModified: row.updated_at.toISOString(), location: `${baseUrl}/Groups/${row.id}` },
  };
}

const SELECT = `
  SELECT t.id, t.name, g.external_id, t.created_at, g.updated_at,
         coalesce((SELECT jsonb_agg(jsonb_build_object('value', u.id, 'display', u.display_name) ORDER BY u.display_name, u.id)
                     FROM (SELECT tm.user_id FROM team_members tm WHERE tm.team_id = t.id LIMIT 1000) m
                     JOIN users u ON u.id = m.user_id AND NOT u.is_bot), '[]'::jsonb) AS members
    FROM scim_groups g JOIN teams t ON t.id = g.team_id`;

const isClash = (error: unknown) => (error as { code?: string })?.code === "23505";

export type GroupWrite = { ok: true; row: ScimGroupRow } | { ok: false; reason: "name_taken" | "external_id_taken" | "unknown_member"; detail?: string };

/** Of `ids`, the ones that are not people in this workspace. */
async function unknownPeople(workspaceId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const found = await query<{ id: string }>(`SELECT id FROM users WHERE workspace_id = $1 AND NOT is_bot AND id = ANY($2::text[])`, [workspaceId, ids]);
  const have = new Set(found.map((r) => r.id));
  return ids.filter((id) => !have.has(id));
}

async function record(actorId: string | null, action: string, target: string, severity: "info" | "warning" = "info") {
  if (actorId) await audit({ actorId, action, category: "user", severity, target: `SCIM: ${target}` });
}

export const scimGroupsRepo = {
  async get(workspaceId: string, id: string): Promise<ScimGroupRow | null> {
    return queryOne<ScimGroupRow>(`${SELECT} WHERE g.workspace_id = $1 AND t.id = $2`, [workspaceId, id]);
  },

  async list(workspaceId: string, filter: ScimFilter | null, startIndex: number, count: number): Promise<{ total: number; rows: ScimGroupRow[] }> {
    const conditions = ["g.workspace_id = $1"];
    const params: unknown[] = [workspaceId];
    if (filter) {
      params.push(filter.value);
      const clause = { displayName: "lower(t.name) = lower($2)", externalId: "g.external_id = $2", id: "t.id = $2" }[filter.attribute as "displayName" | "externalId" | "id"];
      conditions.push(clause ?? "false");
    }
    const where = conditions.join(" AND ");
    const total = await queryOne<{ n: string }>(`SELECT count(*) AS n FROM scim_groups g JOIN teams t ON t.id = g.team_id WHERE ${where}`, params);
    const rows = await query<ScimGroupRow>(`${SELECT} WHERE ${where} ORDER BY lower(t.name), t.id OFFSET ${Number(startIndex - 1)} LIMIT ${Number(count)}`, params);
    return { total: Number(total?.n ?? 0), rows };
  },

  async create(workspaceId: string, actorId: string | null, input: { name: string; externalId: string | null; members: string[] }): Promise<GroupWrite> {
    const unknown = await unknownPeople(workspaceId, input.members);
    if (unknown.length) return { ok: false, reason: "unknown_member", detail: `No such person: ${unknown[0]}` };
    const teamId = `team_${randomUUID()}`;
    try {
      await transaction(async (client) => {
        await client.query(`INSERT INTO teams (id, workspace_id, name, description, created_by) VALUES ($1,$2,$3,'Provisioned by your identity provider',$4)`, [teamId, workspaceId, input.name, actorId]);
        await client.query(`INSERT INTO scim_groups (team_id, workspace_id, external_id) VALUES ($1,$2,$3)`, [teamId, workspaceId, input.externalId]);
      });
    } catch (error) {
      if (isClash(error)) {
        const taken = (error as { constraint?: string }).constraint ?? "";
        return { ok: false, reason: taken.includes("scim_groups") ? "external_id_taken" : "name_taken" };
      }
      throw error;
    }
    if (input.members.length) await teamsRepo.addMembers(workspaceId, teamId, input.members);
    await record(actorId, "scim.group_created", `${input.name} (${input.members.length} members)`, "warning");
    return { ok: true, row: (await scimGroupsRepo.get(workspaceId, teamId)) as ScimGroupRow };
  },

  /**
   * Applies PUT (`replace` true: name, external id and the member list become exactly what was sent) or
   * PATCH operations, in order.
   */
  async apply(workspaceId: string, actorId: string | null, row: ScimGroupRow, operations: GroupOperation[]): Promise<GroupWrite> {
    // Only people being put in must exist; asking to remove someone who is not there is not an error.
    const adding = operations.flatMap((op) => (op.kind === "add" || op.kind === "replace" ? op.ids : []));
    const unknown = await unknownPeople(workspaceId, adding);
    if (unknown.length) return { ok: false, reason: "unknown_member", detail: `No such person: ${unknown[0]}` };

    for (const op of operations) {
      if (op.kind === "rename") {
        const result = await teamsRepo.update(workspaceId, row.id, { name: op.name });
        if (result === "name_taken") return { ok: false, reason: "name_taken" };
      } else if (op.kind === "externalId") {
        try {
          await query(`UPDATE scim_groups SET external_id = $2 WHERE team_id = $1`, [row.id, op.value]);
        } catch (error) {
          if (isClash(error)) return { ok: false, reason: "external_id_taken" };
          throw error;
        }
      } else if (op.kind === "add") {
        await teamsRepo.addMembers(workspaceId, row.id, op.ids);
      } else {
        const current = await teamsRepo.memberIds(workspaceId, row.id);
        const drop = op.kind === "remove" ? (op.ids === "all" ? current : current.filter((id) => (op.ids as string[]).includes(id))) : current.filter((id) => !op.ids.includes(id));
        for (const id of drop) await teamsRepo.removeMember(workspaceId, row.id, id);
        if (op.kind === "replace") await teamsRepo.addMembers(workspaceId, row.id, op.ids);
      }
    }
    await query(`UPDATE scim_groups SET updated_at = now() WHERE team_id = $1`, [row.id]);
    await record(actorId, "scim.group_updated", `${row.name} (${operations.length} changes)`);
    return { ok: true, row: (await scimGroupsRepo.get(workspaceId, row.id)) as ScimGroupRow };
  },

  /** Deletes the group's team. Its channels stay, and so does everyone's access to them (see teamsRepo.remove). */
  async remove(workspaceId: string, actorId: string | null, row: ScimGroupRow): Promise<void> {
    await teamsRepo.remove(workspaceId, row.id);
    await record(actorId, "scim.group_deleted", row.name, "warning");
  },
};
