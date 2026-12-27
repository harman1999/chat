import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@server/lib/session";
import { workspacesRepo } from "@server/repo/workspaces";
import { safeSitePath } from "@/lib/safe-path";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = { title: "Sign in" };

/** Only same-origin paths: `next` comes from the URL, so it is caller-supplied. */
function safeNext(value: string | undefined): string {
  return safeSitePath(value);
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; workspace?: string; sso_error?: string }>;
}) {
  const { next, workspace, sso_error: ssoError } = await searchParams;
  const destination = safeNext(next);

  // Already signed in? Skip the form.
  if (await getSession()) redirect(destination);
  // A link can name the workspace (?workspace=slug) — the switcher does, after
  // signing out of one to sign in to another. Otherwise sign-in works it out
  // from the email.
  const named = workspace ? await workspacesRepo.bySlug(workspace) : null;
  const description = await workspacesRepo.signInDescription(named?.slug);
  return <LoginForm next={destination} workspace={named ?? undefined} description={description} ssoError={ssoError} />;
}
