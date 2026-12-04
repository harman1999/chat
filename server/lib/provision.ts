import { randomBytes } from "node:crypto";
import { usersRepo } from "../repo/users";

/**
 * Creates an ordinary Member for someone an outside system vouches for (a directory, an
 * identity provider): joined to #general, with a password nobody knows — they sign in
 * through that system, or choose one with "Forgot password".
 */
export async function createMemberFor(input: {
  workspaceId: string;
  fullName: string;
  email: string;
  title?: string | null;
  department?: string | null;
}): Promise<{ ok: true; userId: string } | { ok: false }> {
  const password = randomBytes(32).toString("base64url");
  const base = input.fullName.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "") || "user";
  for (let attempt = 0; attempt < 5; attempt++) {
    const details = {
      workspaceId: input.workspaceId,
      fullName: input.fullName,
      email: input.email,
      password,
      username: attempt === 0 ? undefined : `${base}.${Math.floor(100 + Math.random() * 900)}`,
      title: input.title ?? undefined,
      department: input.department ?? undefined,
    };
    let created = await usersRepo.create({ ...details, channels: ["general"] });
    // A workspace without a #general channel still gets the person.
    if (!created.ok && created.reason === "unknown_channels") created = await usersRepo.create(details);
    if (created.ok) return { ok: true, userId: created.user.id };
    if (created.reason !== "username_taken") return { ok: false };
  }
  return { ok: false };
}
