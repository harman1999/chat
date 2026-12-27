"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Eye, EyeOff, Fingerprint, KeyRound, Loader2, Lock, UserRound } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authService } from "@/services";
import type { Credentials, WorkspaceChoice } from "@/services/authService";
import { APP } from "@/lib/constants";
import { initialsOf } from "@/lib/format";
import { reloadAs } from "@/lib/navigation";
import { solvePuzzle } from "@/lib/pow";
import { usePasskeysSupported } from "@/hooks/usePasskeysSupported";
import { conditionalPasskeysAvailable, getPasskey, getPasskeyFromAutofill, PasskeyCancelled } from "@/lib/passkeys";
import { isApiError, USE_MOCK_TRANSPORT } from "@/services/http";
import { AUTH_CARD, AuthLayout } from "./auth-layout";
import { AuthHeading } from "./auth-shell";
import { TwoFactorStep, type SecondStep } from "./two-factor-step";

/** What the single sign-on callback sends back as `?sso_error=`, in words. */
const SSO_ERRORS: Record<string, string> = {
  not_configured: "Single sign-on is not set up for this workspace.",
  denied: "The sign-in was cancelled or refused by the provider.",
  expired: "That sign-in took too long or was already used. Please try again.",
  failed: "Single sign-on could not be completed. Try again, or ask an administrator.",
  no_email: "The provider did not share a verified email address, so we cannot match you to an account.",
  no_account: "No account matches that email. Ask an administrator to invite you.",
  domain_not_allowed: "That email address is not allowed to sign in here.",
  deactivated: "This account has been deactivated.",
  email_unverified: "The email address on the matching account has not been confirmed. Ask an administrator to confirm it, or sign in with your password.",
  owner_password: "The workspace owner signs in with a password, not through single sign-on.",
};

export function LoginForm({
  next = "/workspace",
  workspace,
  description = "",
  ssoError,
}: {
  next?: string;
  /** Set when the link named a workspace; otherwise it is worked out from the email. */
  workspace?: WorkspaceChoice;
  /** What the workspace's owner wrote for this page (plain text; empty when nothing). */
  description?: string;
  /** From `?sso_error=` after a failed single sign-on attempt. */
  ssoError?: string;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(ssoError ? (SSO_ERRORS[ssoError] ?? SSO_ERRORS.failed) : null);
  const { data: sso } = useQuery({
    queryKey: ["sso-options", workspace?.slug ?? null],
    queryFn: () => authService.ssoOptions(workspace?.slug),
    retry: false,
    staleTime: 60_000,
  });
  // When single sign-on is required, the password form is for the owner only,
  // so it stays out of the way until asked for.
  const [showPassword, setShowPassword] = useState(false);
  const passwordFormVisible = !sso?.enforced || showPassword;
  const startHref = (path: "sso" | "saml") =>
    `/api/v1/auth/${path}/start?next=${encodeURIComponent(next)}${workspace ? `&workspace=${encodeURIComponent(workspace.slug)}` : ""}`;
  // One button for each way of signing in that is on (older servers send none of `providers`).
  const providers = sso?.providers ?? (sso?.enabled ? [{ kind: "oidc" as const, label: sso.label }] : []);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  // Filled when the email has accounts in several workspaces and the password
  // matched more than one: the person picks which to enter.
  const [choices, setChoices] = useState<WorkspaceChoice[] | null>(null);
  // Set once the password is right but a code is still needed.
  const [second, setSecond] = useState<SecondStep | null>(null);

  const signIn = async (slug?: string) => {
    setError(null);
    setIsSubmitting(true);
    try {
      // After repeated wrong passwords the server asks for a quick check first (a small
      // puzzle the browser solves by itself); then the same attempt is made again.
      let pow: Credentials["pow"];
      for (let attempt = 0; ; attempt++) {
        try {
          await authService.signIn({ email, password, workspace: slug, remember, pow });
          break;
        } catch (caught) {
          const puzzle = isApiError(caught) && caught.code === "challenge_required" ? (caught.details?.challenge as { id: string; prefix: string; bits: number } | undefined) : undefined;
          if (!puzzle || attempt >= 2) throw caught;
          setChecking(true);
          pow = { id: puzzle.id, nonce: await solvePuzzle(puzzle.prefix, puzzle.bits) };
          setChecking(false);
        }
      }
      reloadAs(next);
    } catch (caught) {
      setChecking(false);
      setIsSubmitting(false);
      if (isApiError(caught) && caught.code === "choose_workspace") {
        setChoices((caught.details?.workspaces as WorkspaceChoice[] | undefined) ?? []);
        return;
      }
      if (isApiError(caught) && (caught.code === "two_factor_required" || caught.code === "two_factor_setup_required")) {
        setSecond({
          challenge: String(caught.details?.challenge ?? ""),
          mode: caught.code === "two_factor_required" ? "verify" : "enrol",
          passkeyOnly: Boolean(caught.details?.passkeyOnly),
          methods: caught.details?.methods as SecondStep["methods"],
        });
        return;
      }
      // The server's own words for a deactivated account or too many
      // attempts; one generic line for a wrong email or password.
      setError(
        isApiError(caught) && caught.status !== 401 ? caught.message : "Email or password is incorrect.",
      );
    }
  };

  const canUsePasskeys = usePasskeysSupported();
  // The autofill request in flight, if any: cancelled before anything else asks the device for a passkey.
  const autofill = useRef<AbortController | null>(null);
  const stopAutofill = () => {
    autofill.current?.abort();
    autofill.current = null;
  };

  /** Signs in with a passkey alone: the device asks for a fingerprint, face or PIN, and that is the whole sign-in. */
  const signInWithPasskey = async () => {
    stopAutofill();
    setError(null);
    setIsSubmitting(true);
    try {
      const { options, token } = await authService.passkeyOptions();
      const response = await getPasskey(options);
      await authService.passkeyVerify(token, response, remember);
      reloadAs(next);
    } catch (caught) {
      setIsSubmitting(false);
      if (caught instanceof PasskeyCancelled) return; // they changed their mind
      setError(isApiError(caught) ? caught.message : caught instanceof Error ? caught.message : "Could not sign in with a passkey.");
    }
  };

  // Offers passkeys in the address field's autofill list, where the browser supports it:
  // pick one and the sign-in completes with no button pressed.
  const listening = canUsePasskeys && passwordFormVisible && !second && !choices;
  useEffect(() => {
    if (!listening || USE_MOCK_TRANSPORT) return;
    const controller = new AbortController();
    autofill.current = controller;
    void (async () => {
      if (!(await conditionalPasskeysAvailable())) return;
      // A challenge lasts five minutes; ask again before it lapses while the page sits open.
      for (let round = 0; round < 6 && !controller.signal.aborted; round++) {
        let timedOut = false;
        try {
          const { options, token } = await authService.passkeyOptions();
          const roundEnd = new AbortController();
          const timer = setTimeout(() => {
            timedOut = true;
            roundEnd.abort();
          }, 4 * 60_000);
          const relay = () => roundEnd.abort();
          controller.signal.addEventListener("abort", relay, { once: true });
          let response: unknown;
          try {
            response = await getPasskeyFromAutofill(options, roundEnd.signal);
          } finally {
            clearTimeout(timer);
            controller.signal.removeEventListener("abort", relay);
          }
          setIsSubmitting(true);
          await authService.passkeyVerify(token, response, remember);
          reloadAs(next);
          return;
        } catch (caught) {
          setIsSubmitting(false);
          if (controller.signal.aborted) return;
          // Our own four-minute timeout ending the round: listen again with a fresh challenge. Anything
          // else (the browser refusing outright, or the person dismissing it) means stop asking.
          if (caught instanceof PasskeyCancelled && timedOut) continue;
          if (caught instanceof PasskeyCancelled) return;
          setError(isApiError(caught) ? caught.message : caught instanceof Error ? caught.message : "Could not sign in with a passkey.");
          return;
        }
      }
    })();
    return () => controller.abort();
    // `remember` is read when a passkey is picked, which is later than this effect: a ref-free closure would be stale, so it is a dependency.
  }, [listening, next, remember]);

  const [reveal, setReveal] = useState(false); // show what was typed in the password field

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void signIn(workspace?.slug);
  };

  if (second) {
    return (
      <TwoFactorStep
        step={second}
        next={next}
        onBack={() => {
          setSecond(null);
          setChoices(null);
          setPassword("");
        }}
      />
    );
  }

  if (choices) {
    return (
      <AuthLayout>
        <AuthHeading
          title="Choose a workspace"
          subtitle={
            <>
              <span className="font-medium text-fg">{email}</span> has an account in each of these.
            </>
          }
        />
        <div className={`space-y-2 ${AUTH_CARD} !p-3`}>
          {choices.map((choice) => (
            <button
              key={choice.slug}
              type="button"
              disabled={isSubmitting}
              onClick={() => void signIn(choice.slug)}
              className="group flex w-full items-center gap-3 rounded-xl border border-border px-3 py-3 text-left transition hover:border-accent/50 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-subtle text-2xs font-bold text-accent-subtle-fg" aria-hidden>
                {initialsOf(choice.name)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-fg">{choice.name}</span>
                <span className="block truncate text-2xs text-fg-subtle">{choice.slug}</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden />
            </button>
          ))}
          {error && (
            <p role="alert" className="rounded-md bg-danger-subtle px-2.5 py-2 text-xs text-danger">
              {error}
            </p>
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="mt-3 w-full"
          onClick={() => {
            setChoices(null);
            setPassword("");
          }}
        >
          Use a different account
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <AuthHeading title={`Sign in to ${APP.name}`} subtitle={workspace ? workspace.name : "Welcome back. Enter your details to continue."} />
      {description && <p className="-mt-3 mb-5 whitespace-pre-line text-sm text-fg-muted">{description}</p>}

      {sso?.enabled && (
        <div className={`mb-4 space-y-3 ${AUTH_CARD}`}>
          {providers.map((provider) => (
            <Button key={provider.kind} asChild variant="primary" size="lg" className="w-full">
              <a href={startHref(provider.kind === "saml" ? "saml" : "sso")}>
                <KeyRound />
                Sign in with {provider.label}
              </a>
            </Button>
          ))}
          {error && !passwordFormVisible && (
            <p role="alert" className="flex items-center gap-1.5 rounded-md bg-danger-subtle px-2.5 py-2 text-xs text-danger">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
              {error}
            </p>
          )}
          {sso.enforced && !showPassword && (
            <button type="button" onClick={() => setShowPassword(true)} className="block w-full text-center text-2xs text-fg-subtle hover:text-fg hover:underline">
              Owner sign-in with a password
            </button>
          )}
        </div>
      )}

      {passwordFormVisible && (
        <form onSubmit={submit} className={`space-y-4 ${AUTH_CARD}`}>
          <div className="space-y-1.5">
            <Label htmlFor="login-email">Email address or username</Label>
            <div className="relative">
              <UserRound className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
              <Input
                id="login-email"
                type="text"
                value={email}
                autoComplete="username webauthn"
                required
                onChange={(event) => setEmail(event.target.value)}
                className="h-10 pl-9"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="login-password">Password</Label>
              <Link href="/forgot-password" className="text-2xs font-medium text-accent hover:underline">
                Forgot password?
              </Link>
            </div>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
              <Input
                id="login-password"
                type={reveal ? "text" : "password"}
                value={password}
                autoComplete="current-password"
                required
                onChange={(event) => setPassword(event.target.value)}
                className="h-10 pl-9 pr-10"
              />
              {/* (named without the word "password", so it is not confused with the field when found by its label) */}
              <button
                type="button"
                onClick={() => setReveal((on) => !on)}
                aria-label={reveal ? "Hide characters" : "Show characters"}
                aria-pressed={reveal}
                className="absolute right-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {reveal ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
              </button>
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm text-fg">
            <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} className="size-4 accent-[var(--accent)]" />
            Keep me signed in
          </label>

          {error && (
            <p role="alert" className="flex items-center gap-1.5 rounded-md bg-danger-subtle px-2.5 py-2 text-xs text-danger">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
              {error}
            </p>
          )}

          <Button type="submit" variant="primary" size="lg" className="w-full" disabled={isSubmitting || !email || !password}>
            {isSubmitting && <Loader2 className="animate-spin" />}
            {checking ? "Running a quick security check…" : "Sign in"}
          </Button>

          {canUsePasskeys && (
            <>
              <div className="flex items-center gap-3 text-2xs text-fg-subtle" aria-hidden>
                <span className="h-px flex-1 bg-border" />
                or
                <span className="h-px flex-1 bg-border" />
              </div>
              <Button type="button" variant="secondary" size="lg" className="w-full" disabled={isSubmitting} onClick={() => void signInWithPasskey()}>
                <Fingerprint />
                Sign in with a passkey
              </Button>
            </>
          )}
        </form>
      )}

      <p className="mt-5 text-center text-xs text-fg-subtle">New here? Accounts are made from an invite link. Ask an administrator to invite you.</p>
    </AuthLayout>
  );
}
