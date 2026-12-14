import { publish } from "@server/lib/events";
import { noContent } from "@server/lib/http";
import { applyGroupPatch, extractGroup, type GroupOperation, ScimError } from "@server/lib/scim";
import { readScimBody, scimJson, scimRoute, type ScimContext } from "@server/lib/scim-http";
import { groupResource, scimGroupsRepo, type ScimGroupRow } from "@server/repo/scim-groups";
import { teamsRepo } from "@server/repo/teams";

type Params = { params: Promise<{ id: string }> };

/** The group, or a SCIM 404 — the same for one that does not exist, one in another workspace, and a team made by hand. */
async function load(scim: ScimContext, params: Params["params"]): Promise<ScimGroupRow> {
  const { id } = await params;
  const row = await scimGroupsRepo.get(scim.workspaceId, id);
  if (!row) throw new ScimError(404, undefined, "Group not found");
  return row;
}

async function write(scim: ScimContext, row: ScimGroupRow, operations: GroupOperation[]) {
  const before = await teamsRepo.memberIds(scim.workspaceId, row.id);
  const result = await scimGroupsRepo.apply(scim.workspaceId, scim.actorId, row, operations);
  if (!result.ok) {
    if (result.reason === "unknown_member") throw new ScimError(400, "invalidValue", result.detail ?? "Unknown member");
    throw new ScimError(409, "uniqueness", result.reason === "external_id_taken" ? "externalId is already in use" : "A team with that name already exists");
  }
  // Leaving a team takes someone out of its channels: their open connections must stop receiving them (and joining shows the new ones).
  const after = await teamsRepo.memberIds(scim.workspaceId, row.id);
  const changed = [...before.filter((id) => !after.includes(id)), ...after.filter((id) => !before.includes(id))];
  if (changed.length > 0) await publish("channel.membership", { teamId: row.id }, { userIds: changed });
  return scimJson(groupResource(result.row, scim.baseUrl));
}

export const GET = scimRoute(async (scim, _request, { params }: Params) => scimJson(groupResource(await load(scim, params), scim.baseUrl)));

/** Replaces the group: its name, external id and exactly the people listed. */
export const PUT = scimRoute(async (scim, request, { params }: Params) => {
  const row = await load(scim, params);
  const group = extractGroup(await readScimBody(request));
  if (!group.displayName) throw new ScimError(400, "invalidValue", "displayName is required");
  const operations: GroupOperation[] = [{ kind: "rename", name: group.displayName }, { kind: "externalId", value: group.externalId ?? null }, { kind: "replace", ids: group.members ?? [] }];
  return write(scim, row, operations);
});

/** Adds or removes people, or renames — what a provider sends as people join and leave a group. */
export const PATCH = scimRoute(async (scim, request, { params }: Params) => {
  const row = await load(scim, params);
  return write(scim, row, applyGroupPatch(await readScimBody(request)));
});

/** Deletes the group's team. Its channels stay as ordinary channels, and nobody loses a conversation they were in. */
export const DELETE = scimRoute(async (scim, _request, { params }: Params) => {
  await scimGroupsRepo.remove(scim.workspaceId, scim.actorId, await load(scim, params));
  return noContent();
});
