import { handler, json, parseBody, problem } from "@server/lib/http";
import { checkPassword, WEAK_MESSAGES } from "@server/lib/password-policy";
import { audit } from "@server/lib/audit";
import type { RateLimitRule } from "@server/lib/rate-limit";
import { acceptInviteSchema } from "@server/lib/schemas";
import { signInAs } from "@server/lib/session";
import { invitesRepo, type InviteProblem } from "@server/repo/invites";
import { ssoRepo } from "@server/repo/sso";
import { twoFactorRepo } from "@server/repo/twoFactor";

/**
 * Public by necessity: the person opening an invite has no account yet. The
 * token in the path is the credential. Bucketed by IP and kept tight, because
 * this is the one place an anonymous caller can create an account.
 */
const JOIN_RULE: RateLimitRule = { limit: 20, windowSeconds: 600, scope: "ip", name: "join" };

const MESSAGE: Record<InviteProblem, string> = {
  not_found: "This invite link is not valid. Check you copied all of it.",
  expired: "This invite link has expired. Ask whoever sent it for a new one.",
  revoked: "This invite link has been turned off. Ask whoever sent it for a new one.",
  used_up: "This invite link has been used as many times as it allows. Ask for a new one.",
};

export const GET = handler(
  async (_request: Request, ctx: { params: Promise<{ token: string }> }) => {
    const { token } = await ctx.params;
    const result = await invitesRepo.preview(token);
    if (!result.ok) return problem(410, result.reason, MESSAGE[result.reason]);
    return json(result.preview);
  },
  { rateLimit: JOIN_RULE },
);

export const POST = handler(
  async (request: Request, ctx: { params: Promise<{ token: string }> }) => {
    const { token } = await ctx.params;
    const body = await parseBody(request, acceptInviteSchema);

    // Where single sign-on is required, people come in through the provider: a password account made here would be given a session
    // straight away (the sign-in page refuses passwords there, this would not), skipping the provider and its rules.
    const workspaceId = await invitesRepo.workspaceOf(token);
    if (workspaceId && (await ssoRepo.isEnforced(workspaceId))) {
      return problem(403, "sso_required", "This workspace requires single sign-on. Use the single sign-on button on the sign-in page.");
    }

    // The domain rule of System settings (an invite link is the one way in that skips the provider): refused before the invite is used.
    if (workspaceId) {
      const domainProblem = await invitesRepo.domainProblem(workspaceId, body.email);
      if (domainProblem) return problem(403, "domain_not_allowed", domainProblem);
    }

    // Before the invite is used up: a refused password leaves the link working for a better one.
    const weak = await checkPassword(body.password, { email: body.email, name: body.fullName });
    if (weak) return problem(422, "weak_password", WEAK_MESSAGES[weak]);

    const result = await invitesRepo.accept({ token, ...body });

    if (!result.ok) {
      if (result.reason !== "account") {
        return problem(410, result.reason, MESSAGE[result.reason]);
      }
      // The account itself was refused — most often an address already in use.
      return result.result.reason === "email_taken"
        ? problem(409, "email_taken", "That email already has an account. Sign in instead.")
        : problem(409, result.result.reason, "Could not create the account with those details.");
    }

    // Signed straight in: joining and then being asked to sign in again with
    // the password just chosen is a step with no purpose.
    // Unless the workspace requires two-factor: a brand-new account has none, and a
    // session here would let them in without it. They sign in next, which walks
    // them through setting it up.
    const signInRequired = await twoFactorRepo.isRequiredForUser(result.userId);
    if (!signInRequired) await signInAs(result.userId, request);

    await audit({
      actorId: result.userId,
      action: "invite.accepted",
      category: "user",
      severity: "info",
      target: body.email,
      request,
    });

    return json({ ok: true, signInRequired }, { status: 201 });
  },
  { rateLimit: JOIN_RULE },
);
