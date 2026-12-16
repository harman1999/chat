import type { SamlClaims, SamlSettings } from "./saml";
import { createMemberFor } from "./provision";
import { ssoRepo } from "../repo/sso";
import { usersRepo } from "../repo/users";

export type SamlResolution =
  | { userId: string }
  | { failure: "no_account" | "domain_not_allowed" | "deactivated" | "failed" | "owner_password" | "email_unverified" };

/**
 * Who this sign-in is, as an account in the workspace: the person already linked to this
 * provider identity; else the one whose email matches (the provider vouching for it — it is
 * trusted for that, as an OpenID Connect provider is); else a new Member, if that is allowed.
 * A domain list, when there is one, applies to everyone not yet linked.
 */
export async function resolveSamlUser(workspaceId: string, settings: SamlSettings, claims: SamlClaims): Promise<SamlResolution> {
  // A transient NameID is different at every sign-in, so it cannot identify anyone; the email stands in.
  const subject = /:transient$/i.test(claims.nameIdFormat) ? `email:${claims.email}` : claims.nameId;

  let userId = await ssoRepo.userForIdentity(workspaceId, claims.issuer, subject);
  // The owner signs in with a password, never through a provider: whoever may configure one can make it vouch for anyone's address.
  if (userId && (await usersRepo.get(userId, workspaceId))?.role === "owner") return { failure: "owner_password" };
  if (!userId) {
    const domain = claims.email.split("@")[1] ?? "";
    if (settings.allowedDomains.length > 0 && !settings.allowedDomains.includes(domain)) return { failure: "domain_not_allowed" };

    const existing = await usersRepo.findByEmail(workspaceId, claims.email);
    if (existing) {
      if (existing.is_bot) return { failure: "no_account" };
      if (existing.role === "owner") return { failure: "owner_password" };
      // An address someone only claimed (changed to, or typed on an invite) is not theirs to link a provider to.
      if (existing.email_unverified) return { failure: "email_unverified" };
      userId = existing.id;
    } else if (settings.autoCreate) {
      const made = await createMemberFor({
        workspaceId,
        fullName: claims.name ?? claims.email.split("@")[0],
        email: claims.email,
      });
      if (!made.ok) return { failure: "failed" };
      userId = made.userId;
    } else {
      return { failure: "no_account" };
    }
    await ssoRepo.link(workspaceId, claims.issuer, subject, userId);
  }

  if ((await usersRepo.accountStatus(userId)) === "deactivated") return { failure: "deactivated" };
  return { userId };
}
