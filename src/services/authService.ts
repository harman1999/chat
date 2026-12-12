import type { User } from "@/types";
import { currentUser } from "@/data";
import { forgetNativeToken, rememberedNativeToken } from "@/lib/native-push";
import { unsubscribeThisDevice } from "@/lib/push";
import { mockResolve, request, USE_MOCK_TRANSPORT } from "./http";
import { resetStartup, startupPart } from "./bootstrap";

export interface Credentials {
  email: string;
  password: string;
  /** Workspace slug, when the email has accounts in more than one. */
  workspace?: string;
  /** Stay signed in after the browser closes (default). */
  remember?: boolean;
  /** The answer to the check the server asked for after repeated wrong passwords. */
  pow?: { id: string; nonce: string };
}

/** What sign-in answers when the email has accounts in several workspaces. */
export interface WorkspaceChoice {
  slug: string;
  name: string;
}

export interface SsoOptions {
  enabled: boolean;
  label: string;
  /** Passwords are switched off for everyone but the owner. */
  enforced: boolean;
  /** Every way of signing in that is on, so the page can show a button for each. */
  providers?: { kind: "oidc" | "saml"; label: string }[];
}

export interface Session {
  user: User;
  expiresAt: string;
}

/** The secret and QR code to add to an authenticator app. */
export interface TwoFactorSetup {
  secret: string;
  otpauthUrl: string;
  /** A ready-to-show image (data URL). */
  qr: string;
}

export interface TwoFactorSignIn extends Session {
  /** Only when a recovery code was used. */
  usedRecoveryCode?: boolean;
  recoveryCodesLeft?: number;
}

/** What the server hands the browser to make or use a passkey. */
export type PasskeyCreationOptions = PublicKeyCredentialCreationOptionsJSON;
export type PasskeyRequestOptions = PublicKeyCredentialRequestOptionsJSON;

export const authService = {
  async signIn(credentials: Credentials): Promise<Session> {
    if (USE_MOCK_TRANSPORT) {
      return mockResolve({
        user: currentUser,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    }
    resetStartup(); // a new person: nothing kept from before is theirs
    return request<Session>("/auth/login", { method: "POST", body: credentials });
  },

  /** Second step of signing in: the challenge from `signIn`, and a code from the app or a recovery code. */
  async verifyTwoFactor(challenge: string, code: string): Promise<TwoFactorSignIn> {
    if (USE_MOCK_TRANSPORT) {
      return mockResolve({ user: currentUser, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    }
    return request<TwoFactorSignIn>("/auth/two-factor/verify", { method: "POST", body: { challenge, code } });
  },

  /** For a workspace that requires two-factor: a new secret to add before getting in. */
  async startTwoFactorEnrolment(challenge: string): Promise<TwoFactorSetup> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ secret: "MOCKMOCKMOCKMOCK", otpauthUrl: "otpauth://totp/mock", qr: "" });
    return request<TwoFactorSetup>("/auth/two-factor/setup", { method: "POST", body: { challenge } });
  },

  /** Proves the new entry works, signs in, and returns the recovery codes (shown once). */
  async finishTwoFactorEnrolment(challenge: string, code: string): Promise<Session & { recoveryCodes: string[] }> {
    if (USE_MOCK_TRANSPORT) {
      return mockResolve({ user: currentUser, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), recoveryCodes: [] });
    }
    return request<Session & { recoveryCodes: string[] }>("/auth/two-factor/enrol", {
      method: "POST",
      body: { challenge, code },
    });
  },

  /** During a required setup: the options for making a passkey instead of (or as well as) an app. */
  async passkeyEnrolOptions(challenge: string): Promise<PasskeyCreationOptions> {
    if (USE_MOCK_TRANSPORT) throw new Error("Passkeys need the real server.");
    return request("/auth/two-factor/passkey-enrol/options", { method: "POST", body: { challenge } });
  },

  /** Saves the passkey just made, signs in, and returns recovery codes when this is their first second step. */
  async passkeyEnrolFinish(challenge: string, name: string, response: unknown): Promise<Session & { recoveryCodes: string[] }> {
    if (USE_MOCK_TRANSPORT) throw new Error("Passkeys need the real server.");
    return request("/auth/two-factor/passkey-enrol/finish", { method: "POST", body: { challenge, name, response } });
  },

  /** First step of signing in with a passkey and nothing typed. */
  async passkeyOptions(): Promise<{ options: PasskeyRequestOptions; token: string }> {
    if (USE_MOCK_TRANSPORT) throw new Error("Passkeys need the real server.");
    return request("/auth/passkey/options", { method: "POST" });
  },

  async passkeyVerify(token: string, response: unknown, remember: boolean): Promise<Session> {
    if (USE_MOCK_TRANSPORT) throw new Error("Passkeys need the real server.");
    return request<Session>("/auth/passkey/verify", { method: "POST", body: { token, response, remember } });
  },

  /** After a password: options asking for one of this person's passkeys. */
  async passkeySecondFactorOptions(challenge: string): Promise<PasskeyRequestOptions> {
    if (USE_MOCK_TRANSPORT) throw new Error("Passkeys need the real server.");
    return request("/auth/two-factor/passkey/options", { method: "POST", body: { challenge } });
  },

  async passkeySecondFactorVerify(challenge: string, response: unknown): Promise<Session> {
    if (USE_MOCK_TRANSPORT) throw new Error("Passkeys need the real server.");
    return request<Session>("/auth/two-factor/passkey/verify", { method: "POST", body: { challenge, response } });
  },

  async signOut(): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 80);
    // Notifications on this device stop with the session (best effort: signing out must always work).
    try {
      const nativeToken = rememberedNativeToken();
      if (nativeToken) {
        await request<void>("/users/me/devices", { method: "DELETE", body: { token: nativeToken } });
        forgetNativeToken();
      }
      const endpoint = await unsubscribeThisDevice();
      if (endpoint) await request<void>("/users/me/push", { method: "DELETE", body: { endpoint } });
    } catch {
      /* the server also forgets a device that fails to receive, and on "sign out everywhere" */
    }
    resetStartup();
    return request<void>("/auth/logout", { method: "POST" });
  },

  /** Whether the sign-in page should offer single sign-on, and under what name. */
  async ssoOptions(workspace?: string): Promise<SsoOptions> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ enabled: false, label: "", enforced: false }, 80);
    return request<SsoOptions>(`/auth/sso/options${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ""}`);
  },

  /** Emails a reset link. The answer is the same whether or not the address has an account. */
  async forgotPassword(email: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 200);
    await request<{ message: string }>("/auth/forgot-password", { method: "POST", body: { email } });
  },

  async resetPassword(token: string, newPassword: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 200);
    return request<void>("/auth/reset-password", { method: "POST", body: { token, newPassword } });
  },

  async me(): Promise<User> {
    if (USE_MOCK_TRANSPORT) return mockResolve(currentUser, 80);
    return startupPart("me", () => request<User>("/auth/me"));
  },
};
