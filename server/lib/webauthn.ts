import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { env } from "../env";
import { redis } from "./redis";
import { hashSecret } from "./secrets";

/**
 * Passkeys (WebAuthn): proof of a private key that never leaves the person's device.
 *
 * The "relying party" is this site: its id is the hostname of PUBLIC_URL, and a
 * response is only accepted if the browser says it came from exactly PUBLIC_URL's
 * origin. A passkey made for one site is useless on a look-alike, which is the point.
 * User verification (a fingerprint, face or PIN on the device) is required every
 * time, so a passkey on its own is two factors: something held and something known
 * or being.
 */
const CHALLENGE_SECONDS = 300;
const RP_NAME = "Helix";

export const rpId = () => new URL(env.publicUrl).hostname;
export const expectedOrigin = () => new URL(env.publicUrl).origin;

/** The person's stable handle for the authenticator: their id as bytes. Never shown to anyone. */
const userHandle = (userId: string) => new TextEncoder().encode(userId);
export const userIdFromHandle = (handle: string | undefined): string | null =>
  handle ? Buffer.from(handle, "base64url").toString("utf8") : null;

/* ------------------------------ registering ------------------------------ */

const registrationKey = (userId: string) => `webauthn:register:${userId}`;

export async function beginRegistration(user: { id: string; email: string; displayName: string }, existingIds: string[]) {
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rpId(),
    userName: user.email,
    userDisplayName: user.displayName,
    userID: userHandle(user.id),
    attestationType: "none",
    // Do not offer to register a key this person already has.
    excludeCredentials: existingIds.map((id) => ({ id })),
    // A discoverable credential, so it can also be used to sign in without typing an
    // address; and always with user verification.
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  await redis.set(registrationKey(user.id), options.challenge, "EX", CHALLENGE_SECONDS);
  return options;
}

export async function finishRegistration(userId: string, response: RegistrationResponseJSON) {
  const challenge = await redis.getdel(registrationKey(userId));
  if (!challenge) return null;
  try {
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: expectedOrigin(),
      expectedRPID: rpId(),
      requireUserVerification: true,
    });
    return result.verified ? result.registrationInfo : null;
  } catch {
    return null;
  }
}

/* ------------------------------ signing in ------------------------------- */

const loginKey = (token: string) => `webauthn:login:${hashSecret(token)}`;

/**
 * Options for signing in with a passkey and no address typed. Returns a token the
 * browser hands back with the response, so the right challenge can be found (and used
 * once) without a session existing yet.
 */
export async function beginPasswordlessLogin() {
  const options = await generateAuthenticationOptions({ rpID: rpId(), userVerification: "required" });
  const token = randomBytes(32).toString("base64url");
  await redis.set(loginKey(token), options.challenge, "EX", CHALLENGE_SECONDS);
  return { options, token };
}

export async function takeLoginChallenge(token: string): Promise<string | null> {
  if (!token || token.length > 100) return null;
  return redis.getdel(loginKey(token));
}

/** Options asking for one of this person's own passkeys, for the second step after a password. */
export async function secondFactorOptions(credentials: { id: string; transports: string[] }[]) {
  return generateAuthenticationOptions({
    rpID: rpId(),
    userVerification: "required",
    allowCredentials: credentials.map((credential) => ({ id: credential.id, transports: credential.transports })),
  });
}

export interface StoredPasskey {
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
}

/** Checks an assertion against a stored key. Returns the new counter, or null for any failure. */
export async function verifyAssertion(response: AuthenticationResponseJSON, expectedChallenge: string, passkey: StoredPasskey) {
  try {
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: expectedOrigin(),
      expectedRPID: rpId(),
      requireUserVerification: true,
      credential: {
        id: passkey.id,
        publicKey: new Uint8Array(passkey.publicKey),
        counter: passkey.counter,
        transports: passkey.transports,
      },
    });
    return result.verified ? result.authenticationInfo : null;
  } catch {
    return null;
  }
}
