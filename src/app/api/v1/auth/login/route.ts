import { handler, json, parseBody, problem } from "@server/lib/http";
import { audit } from "@server/lib/audit";
import { LDAP_ATTEMPT_RULE, LOGIN_ACCOUNT_RULE, LOGIN_IP_RULE, peek, penalise, refund, reset } from "@server/lib/rate-limit";
import { recordLockout } from "@server/lib/lockout";
import { difficultyFor, issue as issuePuzzle, recordFailure, verify as verifyPuzzle } from "@server/lib/pow";
import { notifySecurity } from "@server/lib/security-mail";
import { signInAs } from "@server/lib/session";
import { query } from "@server/db/client";
import { authenticate as authenticateAgainstDirectory, type DirectoryEntry } from "@server/lib/ldap";
import { createMemberFor } from "@server/lib/provision";
import { applyDirectoryRole } from "@server/lib/ldap-roles";
import { mayAskEveryDirectory } from "@server/lib/directory-scope";
import { ldapRepo, type ActiveDirectory } from "@server/repo/ldap";
import { hashPassword, passwordNeedsRehash, verifyPassword } from "@server/lib/password";
import { loginSchema } from "@server/lib/schemas";
import { createChallenge } from "@server/lib/two-factor-challenge";
import { ssoRepo } from "@server/repo/sso";
import { twoFactorRepo } from "@server/repo/twoFactor";
import { mapUser, usersRepo } from "@server/repo/users";

/**
 * Someone the directory vouched for: their account is marked as directory-managed and
 * their name, title and department are brought up to date from it. The email is never
 * changed here, and the password is never stored — the directory is the only place it exists.
 */
async function linkToDirectory(userId: string, entry: DirectoryEntry, directory: ActiveDirectory): Promise<void> {
  await query(
    `UPDATE users SET auth_source = 'ldap',
            display_name = COALESCE($2, display_name), full_name = COALESCE($2, full_name),
            title = COALESCE($3, title), department = COALESCE($4, department)
      WHERE id = $1`,
    [userId, entry.name, entry.title, entry.department],
  );
  // Their role follows their directory groups, where the workspace maps any.
  await applyDirectoryRole(directory, userId, entry);
}

let decoy: Promise<string> | undefined;
function decoyHash(): Promise<string> {
  decoy ??= hashPassword("decoy-password-that-matches-nothing");
  return decoy;
}

/**
 * Signs in.
 *
 * Each workspace has its own accounts, so one email can have several — with
 * different passwords. The password is tried against each, and:
 * - one account accepts it: signed in to that workspace;
 * - several do: the caller is asked which workspace (409 choose_workspace),
 *   and signs in again naming it. Only then is the list shown — the password
 *   has already been proven, so it tells them nothing they could not see by
 *   signing in to each;
 * - none do: the same 401 as an unknown address, so neither reveals which
 *   addresses have accounts.
 */
export const POST = handler(async (request: Request) => {
  const body = await parseBody(request, loginSchema);
  const account = `account:${body.email.toLowerCase()}`;

  // The account bucket is checked before any password work is done, and only
  // failures spend from it. Once it is full the account is locked — even for the
  // right password, or guessing would simply continue. The reply is the same for
  // an address with no account, so a lock reveals nothing.
  const allowance = await peek(request, LOGIN_ACCOUNT_RULE, account);
  if (!allowance.allowed) {
    return problem(429, "rate_limited", "Too many failed sign-in attempts. Try again later, or reset your password.", {
      "Retry-After": String(allowance.retryAfterSeconds),
    });
  }

  // After a few wrong passwords (for this address as typed, or from this network address) the
  // next attempt has to carry the answer to a small puzzle; without it, no password is even checked.
  const bits = await difficultyFor(request, account);
  if (bits > 0 && !(await verifyPuzzle(body.pow, bits))) {
    return json(
      {
        code: "challenge_required",
        message: "Too many wrong passwords. Your browser needs to solve a quick check before trying again.",
        status: 428,
        challenge: await issuePuzzle(bits),
      },
      { status: 428 },
    );
  }

  // The attempt is paid for BEFORE the password is checked, and given back if it turns out not to be a failure (or cleared at once
  // by a success). Counting only after the check let any number of parallel guesses all pass the check above before the first
  // failure was written down.
  const reserved = await penalise(request, LOGIN_ACCOUNT_RULE, account);
  if (!reserved.allowed) {
    return problem(429, "rate_limited", "Too many failed sign-in attempts. Try again later, or reset your password.", {
      "Retry-After": String(reserved.retryAfterSeconds),
    });
  }

  // A bare username (no "@") can only be resolved by a directory, which says who they are.
  const bareUsername = !body.email.includes("@");
  const candidates = bareUsername
    ? []
    : (await usersRepo.accountsForSignIn(body.email, body.workspace)).filter((row) => row.password_hash && !row.passkey_only);
  // Where a workspace has a directory switched on, it is asked first. For a workspace that
  // requires it, a member's local password is not tried at all (the owner always keeps one).
  const directories = await ldapRepo.activeFor([...new Set(candidates.map((row) => row.workspace_id))]);
  const matches: { row: (typeof candidates)[number]; viaDirectory: boolean }[] = [];
  let directoryDown = false;
  for (const row of candidates) {
    // The owner signs in with a password, never through a directory: whoever may configure one can make it vouch for anyone's address.
    const directory = row.role === "owner" || row.email_unverified ? undefined : directories.get(row.workspace_id);
    const directoryOnly = Boolean(directory?.enforced) && row.role !== "owner";
    // Not once this person has had their wrong-password allowance for the directory: a flood
    // of sign-in attempts must not be a way to lock them out of the whole company.
    const directoryOpen = directory ? (await peek(request, LDAP_ATTEMPT_RULE, account)).allowed : false;
    if (directory && directoryOpen) {
      const result = await authenticateAgainstDirectory(directory.config, body.email, body.password);
      if (result.ok) await reset(request, LDAP_ATTEMPT_RULE, account);
      else if (result.reason === "bad_credentials") await penalise(request, LDAP_ATTEMPT_RULE, account);
      // The directory's own address for them must be the one this account has: a name that
      // now points at someone else's entry must not sign into this account.
      if (result.ok && result.entry.email === row.email.toLowerCase()) {
        await linkToDirectory(row.id, result.entry, directory);
        matches.push({ row, viaDirectory: true });
        continue;
      }
      if (!result.ok && result.reason === "unavailable" && directoryOnly) directoryDown = true;
      if (directoryOnly) continue;
    } else if (directory && directoryOnly) {
      continue; // the directory has been tried enough; and a member's local password is not an alternative here
    }
    if (await verifyPassword(body.password, row.password_hash as string)) {
      matches.push({ row, viaDirectory: false });
    } else if (passwordNeedsRehash(row.password_hash as string)) {
      // A wrong guess against an older, cheaper hash would be answered faster
      // than one against an unknown address (which pays the full current cost),
      // and that difference would say which addresses have accounts. Pay it here.
      await verifyPassword(body.password, await decoyHash());
    }
  }
  // Someone the directory vouches for but Helix has not met: where the workspace says so,
  // they get an account (as a Member) the first time they sign in.
  const metWorkspaces = new Set(candidates.map((row) => row.workspace_id));
  // A name with an "@" that matches no account here may still be one the directory knows (an Active Directory user
  // principal name that differs from the person's mail address): it vouches only with the right password, and the person
  // must already have an account (or the workspace makes them one). Which directories are asked is decided in
  // server/lib/directory-scope.ts: never every tenant's, because the typed password goes to the directory.
  const askEvery = mayAskEveryDirectory({
    bareUsername,
    hasLocalAccount: candidates.length > 0,
    workspaceNamed: Boolean(body.workspace),
    enabledDirectories: bareUsername || candidates.length > 0 || body.workspace ? 0 : await ldapRepo.enabledCount(),
  });
  for (const directory of await ldapRepo.autoCreateTargets(body.workspace, askEvery)) {
    if (metWorkspaces.has(directory.workspaceId) || matches.length > 0) continue;
    // The same wrong-password allowance as above: people the directory knows but Helix does not
    // are just as open to being locked out of the company by a flood of attempts.
    if (!(await peek(request, LDAP_ATTEMPT_RULE, account)).allowed) continue;
    const result = await authenticateAgainstDirectory(directory.config, body.email, body.password);
    if (!result.ok) {
      if (result.reason === "bad_credentials") await penalise(request, LDAP_ATTEMPT_RULE, account);
      if (result.reason === "unavailable" && directory.enforced) directoryDown = true;
      continue;
    }
    await reset(request, LDAP_ATTEMPT_RULE, account);
    const existing = await usersRepo.findByEmail(directory.workspaceId, result.entry.email);
    // Not the owner (see above): the directory never vouches for them, even if it names their address.
    if (existing?.role === "owner" || existing?.email_unverified) continue;
    let userId = existing?.id ?? null;
    // Where the workspace does not make accounts, the directory only vouches for people who already have one.
    if (!existing && directory.autoCreate) {
      const made = await createMemberFor({
        workspaceId: directory.workspaceId,
        fullName: result.entry.name ?? result.entry.email.split("@")[0],
        email: result.entry.email,
        title: result.entry.title,
        department: result.entry.department,
      });
      if (made.ok) {
        userId = made.userId;
        void audit({ actorId: made.userId, action: "ldap.user_created", category: "user", severity: "warning", target: `${result.entry.email} (from the directory)`, request });
      }
    }
    if (!userId) continue;
    await linkToDirectory(userId, result.entry, directory);
    const row = (await usersRepo.accountsForSignIn(result.entry.email)).find((candidate) => candidate.id === userId);
    if (row) matches.push({ row, viaDirectory: true });
  }

  // With no account, still spend one hash's time, so the response time does
  // not tell an unknown address from a wrong password.
  if (candidates.length === 0) await verifyPassword(body.password, await decoyHash());

  // A directory that cannot be reached is not a wrong password, and does not count against the account.
  if (matches.length === 0 && directoryDown) {
    await refund(LOGIN_ACCOUNT_RULE, account);
    return problem(503, "directory_unavailable", "The directory could not be reached. Try again in a moment, or ask an administrator.");
  }

  if (matches.length === 0) {
    const spent = reserved; // already counted, up front
    await recordFailure(request);
    // This failure filled the bucket: the account is locked from now on. Tell the
    // people who own it (not the caller — that would confirm the address exists).
    if (spent.remaining === 0 && spent.allowed) {
      for (const row of candidates) {
        void recordLockout(row.id, "password");
        void notifySecurity(row.id, { kind: "locked", minutes: Math.ceil(LOGIN_ACCOUNT_RULE.windowSeconds / 60) }, { request });
        void audit({
          actorId: row.id,
          action: "auth.account_locked",
          category: "auth",
          severity: "warning",
          target: `${row.email} after ${LOGIN_ACCOUNT_RULE.limit} failed sign-ins`,
          request,
        });
      }
    }
    // One message for every case — never reveal whether an address exists.
    return problem(401, "invalid_credentials", "Email or password is incorrect");
  }

  // A successful sign-in clears the account bucket, so a few typos before the
  // right password don't leave anyone locked out.
  await reset(request, LOGIN_ACCOUNT_RULE, account);

  // Said only after the password is proven, so it does not reveal who has an
  // account — and only when no active account matched, so a deactivated one
  // elsewhere never gets in the way.
  const active = matches.filter((match) => match.row.account_status !== "deactivated");
  if (active.length === 0) {
    return problem(403, "account_deactivated", "This account has been deactivated");
  }

  if (active.length > 1) {
    return json(
      {
        code: "choose_workspace",
        message: "This email has accounts in more than one workspace. Choose one.",
        status: 409,
        // Names only: logos are served to members, and this person is not
        // signed in yet.
        workspaces: active.map(({ row }) => ({ slug: row.workspace_slug, name: row.workspace_name })),
      },
      { status: 409 },
    );
  }

  const [{ row, viaDirectory }] = active;
  // With single sign-on required, passwords stop working — except for the owner,
  // who must always be able to get in if the provider is down or misconfigured.
  // Said only after the password is proven, like the other account-specific answers.
  if (row.role !== "owner" && (await ssoRepo.isEnforced(row.workspace_id))) {
    return problem(403, "sso_required", "Your workspace requires single sign-on. Use the single sign-on button.");
  }
  // The password is proven, so this is the one moment its plaintext is on hand
  // to redo an older, cheaper hash at the current cost.
  // Not for a directory sign-in: what was typed is the directory's password, and it must never become a local one.
  if (!viaDirectory && passwordNeedsRehash(row.password_hash as string)) {
    await query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [row.id, await hashPassword(body.password)]);
  }
  // The password alone is not enough here. No session is issued yet: the browser
  // gets a short-lived challenge to answer with a code (or, where the workspace
  // requires two-factor and this person has not set it up, to set it up first).
  const methods = await twoFactorRepo.methods(row.id);
  const passkeysRequired = await twoFactorRepo.passkeysRequired(row.workspace_id);
  // Where passkeys are required and this person has none: with an app set up they prove it
  // first (the verify step then sends them on to add a passkey); with nothing, they add one now.
  if (passkeysRequired && methods.passkeys === 0 && !methods.totp) {
    return json(
      {
        code: "two_factor_setup_required",
        message: "Your workspace requires a passkey. Add one to continue.",
        status: 403,
        challenge: await createChallenge(row.id, "enrol_passkey", body.remember),
        passkeyOnly: true,
      },
      { status: 403 },
    );
  }
  if (methods.totp || methods.passkeys > 0) {
    return json(
      {
        code: "two_factor_required",
        message: methods.totp ? "Enter the code from your authenticator app." : "Use your passkey to finish signing in.",
        status: 403,
        challenge: await createChallenge(row.id, "verify", body.remember),
        // So the screen offers what this person actually has.
        methods: { totp: methods.totp, passkey: methods.passkeys > 0 },
      },
      { status: 403 },
    );
  }
  if (await twoFactorRepo.isRequired(row.workspace_id)) {
    return json(
      {
        code: "two_factor_setup_required",
        message: "Your workspace requires two-factor sign-in. Set it up to continue.",
        status: 403,
        challenge: await createChallenge(row.id, "enrol", body.remember),
      },
      { status: 403 },
    );
  }
  const { expiresAt } = await signInAs(row.id, request, undefined, body.remember);
  if (viaDirectory) {
    void audit({ actorId: row.id, action: "auth.ldap_login", category: "auth", severity: "info", target: row.email, request });
  }
  return json({
    user: mapUser(row),
    expiresAt: expiresAt.toISOString(),
  });
}, { rateLimit: LOGIN_IP_RULE });

