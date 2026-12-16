import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { SignedXml } from "xml-crypto";

/** A throwaway signing key and self-signed certificate, as an identity provider would have. */
export function makeIdentity(days = 30): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), "saml-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", String(days), "-subj", "/CN=test-idp"], { stdio: "ignore" });
    return { key: readFileSync(join(dir, "k.pem"), "utf8"), cert: readFileSync(join(dir, "c.pem"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The request id the server put in the redirect it sent the browser to. */
export function requestIdFrom(location: string): string {
  const url = new URL(location);
  const xml = inflateRawSync(Buffer.from(url.searchParams.get("SAMLRequest") ?? "", "base64")).toString("utf8");
  const id = xml.match(/\sID="([^"]+)"/)?.[1];
  if (!id) throw new Error("no request id");
  return id;
}

export interface ResponseOptions {
  key: string;
  cert: string;
  issuer: string;
  audience: string;
  recipient: string;
  inResponseTo: string;
  email?: string | null;
  name?: string;
  nameId?: string;
  nameIdFormat?: string;
  /** Seconds relative to now. */
  notBefore?: number;
  notOnOrAfter?: number;
  /** "assertion" signs the assertion; "response" the whole response; "none" neither; "both". */
  sign?: "assertion" | "response" | "none" | "both";
  algorithm?: "sha256" | "sha1";
  status?: string;
  assertionId?: string;
  /** Raw XML to place before the response element (for DOCTYPE attacks). */
  prolog?: string;
  /** A second, unsigned assertion slipped in (signature-wrapping attempt). */
  extraAssertion?: string;
}

const iso = (offsetSeconds: number) => new Date(Date.now() + offsetSeconds * 1000).toISOString();
const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

function sign(xml: string, key: string, cert: string, referenceXPath: string, algorithm: "sha256" | "sha1", after: string): string {
  const sig = new SignedXml({
    privateKey: key,
    publicCert: cert,
    signatureAlgorithm: algorithm === "sha1" ? "http://www.w3.org/2000/09/xmldsig#rsa-sha1" : "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  sig.addReference({
    xpath: referenceXPath,
    transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"],
    digestAlgorithm: algorithm === "sha1" ? "http://www.w3.org/2000/09/xmldsig#sha1" : "http://www.w3.org/2001/04/xmlenc#sha256",
  });
  sig.computeSignature(xml, { location: { reference: after, action: "after" } });
  return sig.getSignedXml();
}

/** A SAML response as an identity provider would send it — and, by options, as an attacker would forge it. Base64, ready to POST. */
export function buildResponse(o: ResponseOptions): string {
  const responseId = `_${randomBytes(12).toString("hex")}`;
  const assertionId = o.assertionId ?? `_${randomBytes(12).toString("hex")}`;
  const email = o.email === undefined ? "person@example.test" : o.email;
  const attributes =
    (email ? `<saml:Attribute Name="email"><saml:AttributeValue>${esc(email)}</saml:AttributeValue></saml:Attribute>` : "") +
    (o.name ? `<saml:Attribute Name="name"><saml:AttributeValue>${esc(o.name)}</saml:AttributeValue></saml:Attribute>` : "");
  const assertion =
    `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" Version="2.0" IssueInstant="${iso(0)}">` +
    `<saml:Issuer>${esc(o.issuer)}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="${o.nameIdFormat ?? "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress"}">${esc(o.nameId ?? email ?? "nobody")}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${esc(o.inResponseTo)}" NotOnOrAfter="${iso(o.notOnOrAfter ?? 300)}" Recipient="${esc(o.recipient)}"/></saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${iso(o.notBefore ?? -30)}" NotOnOrAfter="${iso(o.notOnOrAfter ?? 300)}"><saml:AudienceRestriction><saml:Audience>${esc(o.audience)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${iso(0)}" SessionIndex="${assertionId}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    `<saml:AttributeStatement>${attributes}</saml:AttributeStatement></saml:Assertion>`;
  const algorithm = o.algorithm ?? "sha256";
  const mode = o.sign ?? "assertion";
  let signedAssertion = assertion;
  if (mode === "assertion" || mode === "both") {
    signedAssertion = sign(assertion, o.key, o.cert, `//*[local-name(.)='Assertion']`, algorithm, `//*[local-name(.)='Issuer']`);
  }
  let response =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${responseId}" Version="2.0" IssueInstant="${iso(0)}" Destination="${esc(o.recipient)}" InResponseTo="${esc(o.inResponseTo)}">` +
    `<saml:Issuer>${esc(o.issuer)}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="${o.status ?? "urn:oasis:names:tc:SAML:2.0:status:Success"}"/></samlp:Status>` +
    signedAssertion +
    (o.extraAssertion ?? "") +
    `</samlp:Response>`;
  if (mode === "response" || mode === "both") {
    response = sign(response, o.key, o.cert, `/*[local-name(.)='Response']`, algorithm, `/*[local-name(.)='Response']/*[local-name(.)='Issuer']`);
  }
  return Buffer.from((o.prolog ?? "") + response).toString("base64");
}
