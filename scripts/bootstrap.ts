/**
 * Sets up a brand-new installation: the first workspace and its owner.
 *
 * A fresh database has migrations applied but no workspace, no roles and no
 * people, so nobody can sign in. The demo seed would fill it with fake accounts
 * that share a published password and refuses to run in production, so this is
 * the production way in: one workspace, its built-in roles and permissions, a
 * #general channel, and an Owner account.
 *
 *   npm run bootstrap -- --workspace "Acme" \
 *     --email owner@acme.com --name "Ada Lovelace" --password "a long password"
 *
 * In the production container:
 *   docker compose -f docker-compose.prod.yml exec web node dist/scripts/bootstrap.mjs \
 *     --workspace "Acme" --email owner@acme.com --name "Ada Lovelace" --password "…"
 *
 * It refuses to run when a workspace already exists, so it cannot be used to
 * add a second owner by accident. (More people: Administration → Users, or
 * `create-user`.) Turn on two-factor for the owner straight after signing in.
 */
import { config } from "dotenv";
import { createFirstWorkspace } from "../server/lib/bootstrap";
import { checkPassword, WEAK_MESSAGES } from "../server/lib/password-policy";

config({ path: ".env.local", quiet: true });

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index !== -1) return process.argv[index + 1];
  // A password given on the command line is visible to everyone on the machine in the process list: HELIX_PASSWORD keeps it out of it.
  return name === "password" ? process.env.HELIX_PASSWORD || undefined : undefined;
}

function fail(message: string): never {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

const MESSAGES = {
  invalid_email: "That email address does not look valid.",
  password_too_short: "The password must be at least 12 characters.",
  workspace_exists:
    "This installation already has a workspace, so nothing was changed. Add people in Administration → Users, or with `create-user`.",
  owner_failed: "Could not create the owner. Nothing was changed.",
} as const;

async function main() {
  const workspaceName = arg("workspace")?.trim();
  const email = arg("email")?.trim();
  const fullName = arg("name")?.trim();
  const password = arg("password");

  if (!workspaceName || !email || !fullName || !password) {
    fail('Required: --workspace "Name" --email <address> --name "Full Name" --password <password>');
  }

  const weak = await checkPassword(password, { email, name: fullName });
  if (weak) fail(WEAK_MESSAGES[weak]);

  const result = await createFirstWorkspace({ workspaceName, email, fullName, password });
  if (!result.ok) fail(`${MESSAGES[result.reason]}${result.detail ? ` (${result.detail})` : ""}`);

  console.log(`
  Workspace "${workspaceName}" is ready.
    workspace  ${result.workspaceId}   (slug: ${result.slug})
    owner      ${result.ownerName} <${result.ownerEmail}>

  Sign in at /login with that email and password, then turn on two-factor in
  Settings → Profile.
`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
