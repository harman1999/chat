"use client";

import { AlertTriangle, Fingerprint, Loader2, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { AppLogo } from "@/components/common";
import { Button } from "@/components/ui/button";
import { reloadAs } from "@/lib/navigation";
import { usePasskeysSupported } from "@/hooks/usePasskeysSupported";
import { createPasskey, getPasskey, PasskeyCancelled } from "@/lib/passkeys";
import { authService, type TwoFactorSetup } from "@/services/authService";
import { isApiError } from "@/services/http";
import { CodeField, RecoveryCodes, SecretPanel } from "./two-factor-parts";

export interface SecondStep {
  challenge: string;
  /** `verify`: they have it set up. `enrol`: the workspace requires it and they do not yet. */
  mode: "verify" | "enrol";
  /** For `verify`: which second steps this person has. Missing means a code. */
  methods?: { totp: boolean; passkey: boolean };
  /** For `enrol`: the workspace requires a passkey, so an app is not an option. */
  passkeyOnly?: boolean;
}

/**
 * What follows a correct password when two-factor is on: a code from the app, or —
 * where the workspace requires it and this person has not set it up — setting it up
 * first. No session exists until this is done; the challenge from the password step
 * is all that connects the two.
 */
export function TwoFactorStep({ step: initial, next, onBack }: { step: SecondStep; next: string; onBack: () => void }) {
  // The step can change under us: after an app code, a workspace that requires passkeys asks for one.
  const [step, setStep] = useState(initial);
  const [passkeyChosen, setPasskeyChosen] = useState(false);
  const [passkeyName, setPasskeyName] = useState("This device");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [expired, setExpired] = useState(false);

  const fail = (caught: unknown, fallback: string) => {
    if (isApiError(caught) && caught.code === "challenge_expired") setExpired(true);
    setError(isApiError(caught) ? caught.message : fallback);
  };

  // Enrolling: fetch the secret as soon as this screen opens.
  useEffect(() => {
    if (step.mode !== "enrol" || step.passkeyOnly) return;
    let cancelled = false;
    authService
      .startTwoFactorEnrolment(step.challenge)
      .then((result) => !cancelled && setSetup(result))
      .catch((caught) => !cancelled && fail(caught, "Could not start setup. Go back and try again."));
    return () => {
      cancelled = true;
    };
  }, [step.challenge, step.mode, step.passkeyOnly]);

  const hasPasskey = Boolean(step.methods?.passkey);
  // A person with only passkeys can still use a recovery code, so the field stays.
  const hasApp = step.methods?.totp ?? true;
  const canUsePasskeys = usePasskeysSupported();

  const finishWithPasskey = async () => {
    setError(null);
    setIsBusy(true);
    try {
      const options = await authService.passkeySecondFactorOptions(step.challenge);
      const response = await getPasskey(options);
      await authService.passkeySecondFactorVerify(step.challenge, response);
      reloadAs(next);
    } catch (caught) {
      setIsBusy(false);
      if (caught instanceof PasskeyCancelled) return;
      fail(caught, caught instanceof Error ? caught.message : "Could not use the passkey. Try again.");
    }
  };

  /** Required setup with a passkey: make one, save it, and the person is in. */
  const enrolWithPasskey = async () => {
    setError(null);
    setIsBusy(true);
    try {
      const options = await authService.passkeyEnrolOptions(step.challenge);
      const made = await createPasskey(options);
      const result = await authService.passkeyEnrolFinish(step.challenge, passkeyName.trim() || "This device", made);
      if (result.recoveryCodes.length > 0) {
        setRecoveryCodes(result.recoveryCodes);
        setIsBusy(false);
      } else {
        reloadAs(next);
      }
    } catch (caught) {
      setIsBusy(false);
      if (caught instanceof PasskeyCancelled) return;
      fail(caught, caught instanceof Error ? caught.message : "Could not add the passkey. Try again.");
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setIsBusy(true);
    try {
      if (step.mode === "verify") {
        await authService.verifyTwoFactor(step.challenge, code);
        reloadAs(next);
      } else {
        const result = await authService.finishTwoFactorEnrolment(step.challenge, code);
        // They are signed in now, but the recovery codes are shown once — hold
        // the redirect until they have been saved.
        setRecoveryCodes(result.recoveryCodes);
        setIsBusy(false);
      }
    } catch (caught) {
      setIsBusy(false);
      setCode("");
      if (isApiError(caught) && caught.code === "two_factor_setup_required" && caught.details?.passkeyOnly) {
        // The code was right; the workspace now needs a passkey too.
        setStep({ challenge: String(caught.details.challenge ?? ""), mode: "enrol", passkeyOnly: true });
        return;
      }
      fail(caught, "Could not check that code. Try again.");
    }
  };

  const verifying = step.mode === "verify";
  const enrolPasskey = !verifying && (step.passkeyOnly || passkeyChosen);
  const canPasskeyEnrol = usePasskeysSupported();
  const heading = recoveryCodes
    ? "Save your recovery codes"
    : verifying
      ? "Two-factor authentication"
      : "Set up two-factor authentication";

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <span className="mb-3 grid size-11 place-items-center rounded-xl bg-accent text-accent-fg shadow-sm">
            <AppLogo className="size-6" />
          </span>
          <h1 className="text-xl font-semibold tracking-tight text-fg">{heading}</h1>
          {!recoveryCodes && (
            <p className="mt-1 text-sm text-fg-muted">
              {verifying
                ? hasPasskey && !hasApp
                  ? "Use your passkey to finish signing in."
                  : hasPasskey
                    ? "Use your passkey, or enter the 6-digit code from your authenticator app."
                    : "Enter the 6-digit code from your authenticator app."
                : step.passkeyOnly
                  ? "Your workspace requires a passkey. Your device will ask for a fingerprint, face or PIN."
                  : passkeyChosen
                    ? "Your device will ask for a fingerprint, face or PIN."
                    : "Your workspace requires it. Add Helix to an authenticator app, then enter the code it shows."}
            </p>
          )}
        </div>

        <div className="rounded-xl border border-border bg-surface p-5 shadow-sm">
          {recoveryCodes ? (
            <RecoveryCodes codes={recoveryCodes} doneLabel="Continue to Helix" onDone={() => reloadAs(next)} />
          ) : (
            enrolPasskey ? (
              <div className="space-y-4">
                {!canPasskeyEnrol && (
                  <p className="rounded-md bg-surface-subtle px-2.5 py-2 text-xs text-fg-muted">
                    This browser cannot make passkeys. Use a recent Chrome, Safari, Edge or Firefox{step.passkeyOnly ? "." : ", or go back and use an app."}
                  </p>
                )}
                <div className="space-y-1.5">
                  <label htmlFor="passkey-enrol-name" className="text-xs font-medium text-fg">Name (so you can tell your devices apart)</label>
                  <input
                    id="passkey-enrol-name"
                    value={passkeyName}
                    maxLength={60}
                    onChange={(event) => setPasskeyName(event.target.value)}
                    className="h-9 w-full rounded-md border border-border bg-surface px-2.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  />
                </div>
                {error && (
                  <p role="alert" className="flex items-center gap-1.5 rounded-md bg-danger-subtle px-2.5 py-2 text-xs text-danger">
                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                    {error}
                  </p>
                )}
                {!expired && (
                  <Button type="button" variant="primary" size="lg" className="w-full" disabled={isBusy || !canPasskeyEnrol} onClick={() => void enrolWithPasskey()}>
                    {isBusy ? <Loader2 className="animate-spin" /> : <Fingerprint />}
                    Add a passkey and sign in
                  </Button>
                )}
                {!step.passkeyOnly && (
                  <button type="button" className="block w-full text-center text-2xs text-fg-subtle hover:text-fg hover:underline" onClick={() => { setPasskeyChosen(false); setError(null); }}>
                    Use an authenticator app instead
                  </button>
                )}
              </div>
            ) : (
            <form onSubmit={submit} className="space-y-4">
              {!verifying &&
                (setup ? (
                  <SecretPanel qr={setup.qr} secret={setup.secret} />
                ) : (
                  !expired && (
                    <p className="flex items-center gap-2 text-sm text-fg-muted">
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                      Preparing your code…
                    </p>
                  )
                ))}

              {verifying && hasPasskey && canUsePasskeys && !expired && (
                <Button type="button" variant="primary" size="lg" className="w-full" disabled={isBusy} onClick={() => void finishWithPasskey()}>
                  {isBusy ? <Loader2 className="animate-spin" /> : <Fingerprint />}
                  Use a passkey
                </Button>
              )}
              {verifying && hasPasskey && !canUsePasskeys && (
                <p className="rounded-md bg-surface-subtle px-2.5 py-2 text-xs text-fg-muted">
                  This browser cannot use passkeys. Use a recovery code, or sign in on a device that can.
                </p>
              )}

              {(verifying || setup) && (
                <CodeField
                  id="two-factor-code"
                  label={verifying ? (hasApp ? "Authentication code" : "Recovery code") : "Code from the app"}
                  value={code}
                  onChange={(value) => {
                    setCode(value);
                    setError(null);
                  }}
                  allowRecovery={verifying}
                  autoFocus
                />
              )}

              {error && (
                <p role="alert" className="flex items-center gap-1.5 rounded-md bg-danger-subtle px-2.5 py-2 text-xs text-danger">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                  {error}
                </p>
              )}

              {!expired && (verifying || setup) && (
                <Button type="submit" variant={verifying && hasPasskey ? "secondary" : "primary"} size="lg" className="w-full" disabled={isBusy || code.trim().length < 6}>
                  {isBusy ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
                  {verifying ? "Verify" : "Turn on and sign in"}
                </Button>
              )}
              {verifying && (
                <p className="text-center text-2xs text-fg-subtle">
                  Lost your {hasPasskey ? "device" : "phone"}? Enter one of your recovery codes instead.
                </p>
              )}
              {!verifying && !expired && canPasskeyEnrol && (
                <button type="button" className="block w-full text-center text-2xs text-fg-subtle hover:text-fg hover:underline" onClick={() => { setPasskeyChosen(true); setError(null); }}>
                  Use a passkey instead (fingerprint, face, PIN or security key)
                </button>
              )}
            </form>
            )
          )}
        </div>

        {!recoveryCodes && (
          <Button variant="ghost" size="sm" className="mt-3 w-full" onClick={onBack}>
            {expired ? "Back to sign in" : "Use a different account"}
          </Button>
        )}
      </div>
    </main>
  );
}
