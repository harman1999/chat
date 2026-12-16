import { X509Certificate } from "node:crypto";
import { SAML, SamlStatusError, ValidateInResponseTo } from "@node-saml/node-saml";
import { env } from "../env";
import { samlCache } from "./saml-cache";

/**
 * SAML 2.0 single sign-on, as a service provider.
 *
 * The signature and timing checks are the library's (@node-saml/node-saml); this file sets
 * it up strictly and adds what it leaves to the caller:
 *  - only sign-ins this server started: every response must answer a request id this server
 *    issued, and is accepted once ("IdP-initiated" sign-in is deliberately not supported,
 *    because an unsolicited response cannot be tied to the browser that asked for it);
 *  - at least one valid signature from the provider's certificate(s), on the response or the
 *    assertion — never neither; the audience must be this server; the issuer must be the
 *    configured provider; timing is checked with a minute of clock slack and an assertion
 *    is accepted for at most ten minutes after it was issued;
 *  - a response with a DOCTYPE or entity (XML external entity / expansion attacks), an
 *    oversized one, or one signed with SHA-1 is refused before it is parsed any further;
 *  - the same assertion is never accepted twice.
 */
export const spEntityId = () => `${env.publicUrl}/api/v1/auth/saml/metadata`;
export const acsUrl = () => `${env.publicUrl}/api/v1/auth/saml/acs`;

export interface SamlSettings {
  enabled: boolean;
  label: string;
  idpEntityId: string;
  ssoUrl: string;
  idpCerts: string[];
  emailAttribute: string;
  nameAttribute: string | null;
  allowedDomains: string[];
  autoCreate: boolean;
  enforced: boolean;
}

export type SamlFailure = "invalid" | "denied" | "no_email";

export class SamlError extends Error {
  constructor(
    public kind: SamlFailure,
    message: string,
  ) {
    super(message);
    this.name = "SamlError";
  }
}

const MAX_RESPONSE_CHARS = 700_000;

function client(settings: SamlSettings): SAML {
  return new SAML({
    callbackUrl: acsUrl(),
    entryPoint: settings.ssoUrl,
    issuer: spEntityId(),
    idpIssuer: settings.idpEntityId,
    idpCert: settings.idpCerts,
    audience: spEntityId(),
    // Neither is *required* on its own (providers differ in which they sign), but one valid
    // signature is: with the response unsigned the assertion must verify, and vice versa.
    wantAssertionsSigned: false,
    wantAuthnResponseSigned: false,
    validateInResponseTo: ValidateInResponseTo.always,
    rejectReplayedAssertions: true,
    cacheProvider: samlCache,
    requestIdExpirationPeriodMs: 10 * 60_000,
    acceptedClockSkewMs: 60_000,
    maxAssertionAgeMs: 10 * 60_000,
    // Let the provider decide how to authenticate and which name format to use.
    disableRequestedAuthnContext: true,
    identifierFormat: null,
    signatureAlgorithm: "sha256",
    digestAlgorithm: "sha256",
  });
}

/** Where to send the browser to sign in, with the state that must come back. */
export async function authorizeUrl(settings: SamlSettings, relayState: string): Promise<string> {
  return client(settings).getAuthorizeUrlAsync(relayState, undefined, {});
}

/**
 * This server's metadata, for the provider's administrator to import. It says nothing about
 * the provider, and is wanted before the provider is set up, so it needs no settings.
 */
export function serviceProviderMetadata(): string {
  return client({
    enabled: false, label: "", idpEntityId: "unused", ssoUrl: acsUrl(), idpCerts: ["unused"], emailAttribute: "email",
    nameAttribute: null, allowedDomains: [], autoCreate: false, enforced: false,
  }).generateServiceProviderMetadata(null, null);
}

const first = (value: unknown): string | null => {
  const item = Array.isArray(value) ? value[0] : value;
  return typeof item === "string" && item.trim() ? item.trim() : null;
};

export interface SamlClaims {
  issuer: string;
  nameId: string;
  nameIdFormat: string;
  email: string;
  name: string | null;
}

/**
 * Checks a response from the provider and returns who it says is signing in.
 * Throws a SamlError for anything wrong; the reason is for the server log, never the person.
 */
export async function validateResponse(settings: SamlSettings, samlResponse: string): Promise<SamlClaims> {
  if (!samlResponse || samlResponse.length > MAX_RESPONSE_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(samlResponse)) {
    throw new SamlError("invalid", "the response is missing, too large, or not base64");
  }
  const xml = Buffer.from(samlResponse, "base64").toString("utf8");
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml)) throw new SamlError("invalid", "the response contains a DOCTYPE or entity");
  if (/rsa-sha1|xmldsig#sha1|#sha1\b/i.test(xml)) throw new SamlError("invalid", "the response uses SHA-1");

  // The library only warns about a response meant for another place, or one reporting failure
  // beside an assertion, so both are refused here. Both checks can only ever refuse.
  const root = xml.match(/<(?:\w+:)?Response\b[^>]*>/)?.[0] ?? "";
  const destination = root.match(/\sDestination="([^"]*)"/)?.[1];
  if (destination !== undefined && destination !== acsUrl()) throw new SamlError("invalid", "the response is addressed to a different place");
  const topStatus = xml.match(/<(?:\w+:)?StatusCode\b[^>]*\sValue="([^"]*)"/)?.[1];
  if (topStatus && !/:status:Success$/.test(topStatus)) throw new SamlError("denied", `the provider reported ${topStatus.split(":").pop()}`);

  let profile;
  try {
    ({ profile } = await client(settings).validatePostResponseAsync({ SAMLResponse: samlResponse }));
  } catch (error) {
    // The provider said no (the person cancelled, or authentication failed): not an attack.
    if (error instanceof SamlStatusError) throw new SamlError("denied", error.message);
    throw new SamlError("invalid", String((error as Error)?.message ?? error));
  }
  if (!profile) throw new SamlError("invalid", "no profile in the response");
  // The assertion that was verified must be one for this server's own endpoint (a bearer
  // confirmation naming it), or it was issued for some other service and merely passed along.
  const verified = profile.getAssertionXml?.() ?? "";
  const recipients = [...verified.matchAll(/<(?:\w+:)?SubjectConfirmationData\b[^>]*\sRecipient="([^"]*)"/g)].map((match) => match[1]);
  if (!recipients.includes(acsUrl())) throw new SamlError("invalid", "the assertion is not addressed to this server");

  const attributes = (profile.attributes ?? {}) as Record<string, unknown>;
  let email = first(attributes[settings.emailAttribute])?.toLowerCase() ?? null;
  // Some providers send the email as the name itself.
  if (!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.nameID ?? "")) email = profile.nameID.toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new SamlError("no_email", "no usable email address in the response");
  }
  return {
    issuer: profile.issuer,
    nameId: profile.nameID,
    nameIdFormat: profile.nameIDFormat ?? "",
    email,
    name: settings.nameAttribute ? first(attributes[settings.nameAttribute]) : null,
  };
}

/** For validating what an administrator pastes: certificates must parse, be strong, and not have expired. */
export function certificateProblem(pem: string): string | null {
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(pem);
  } catch {
    return "That is not a valid certificate. Paste it in PEM form (-----BEGIN CERTIFICATE-----).";
  }
  const key = cert.publicKey;
  if (key.asymmetricKeyType === "rsa" && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) return "The certificate's key is too weak (RSA under 2048 bits).";
  if (!["rsa", "ec"].includes(key.asymmetricKeyType ?? "")) return "The certificate's key type is not supported (use RSA or EC).";
  if (new Date(cert.validTo).getTime() < Date.now()) return `That certificate expired on ${new Date(cert.validTo).toISOString().slice(0, 10)}.`;
  return null;
}

/** What may be used as a provider address: https, or plain http to this machine in development. */
export function ssoUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "The sign-in address must be a full address, like https://idp.example.com/sso.";
  }
  if (url.username || url.password) return "The sign-in address must not contain a user name or password.";
  if (url.protocol === "https:") return null;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "http:" && local && process.env.NODE_ENV !== "production") return null;
  return "The sign-in address must use https.";
}
