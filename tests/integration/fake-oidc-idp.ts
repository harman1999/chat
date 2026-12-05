import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

/** What the next ID token should say, and how it should be (mis)signed. */
export interface Scenario {
  sub?: string;
  email?: string | null;
  email_verified?: boolean | string;
  name?: string;
  /** Mistakes a forger or a misconfigured provider might make. */
  nonce?: string | null;
  aud?: string;
  iss?: string;
  /** Seconds from now (negative: already expired). */
  expiresIn?: number;
  /** How it is signed: the provider's real key, a key nobody told the app about, none at all, or HS256 using the public key as the secret. */
  signedBy?: "provider" | "stranger" | "none" | "hmac-with-public-key";
  /** Answer the token request with this instead of a token. */
  tokenStatus?: number;
  /** Answer the authorize request with `?error=…` instead of a code. */
  authorizeError?: string;
}

interface Issued {
  nonce: string;
  challenge: string;
  clientId: string;
  redirectUri: string;
  scenario: Scenario;
}

/**
 * A stand-in for an OpenID Connect provider (Google, Entra, Okta…): discovery, signing keys, the authorize
 * and token endpoints with PKCE and client authentication checked the way a real one does, and ID tokens
 * that can be forged on demand. The app under test reaches it because the integration run allows private targets.
 */
export async function startFakeOidcProvider(options: { clientId: string; clientSecret: string }) {
  const real = await generateKeyPair("RS256", { extractable: true });
  const stranger = await generateKeyPair("RS256", { extractable: true });
  const publicJwk: JWK = { ...(await exportJWK(real.publicKey)), kid: "real-key", alg: "RS256", use: "sig" };

  const codes = new Map<string, Issued>();
  const log = {
    /** Parameters of every authorize request, as the app sent them. */
    authorize: [] as Record<string, string>[],
    /** Every token request and whether the provider accepted it. */
    token: [] as { ok: boolean; reason?: string; usedBasicAuth: boolean }[],
  };
  const state = { scenario: {} as Scenario, port: 0 };
  let issuer = "";

  const send = (response: import("node:http").ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    response.writeHead(status, { "Content-Type": "application/json", ...headers });
    response.end(JSON.stringify(body));
  };

  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", issuer || "http://localhost");
    if (request.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      return send(response, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      });
    }
    if (request.method === "GET" && url.pathname === "/jwks") return send(response, 200, { keys: [publicJwk] });

    if (request.method === "GET" && url.pathname === "/authorize") {
      const params = Object.fromEntries(url.searchParams);
      log.authorize.push(params);
      const back = new URL(params.redirect_uri);
      if (params.state) back.searchParams.set("state", params.state);
      if (state.scenario.authorizeError) {
        back.searchParams.set("error", state.scenario.authorizeError);
      } else {
        const code = randomBytes(16).toString("hex");
        codes.set(code, {
          nonce: params.nonce,
          challenge: params.code_challenge,
          clientId: params.client_id,
          redirectUri: params.redirect_uri,
          scenario: { ...state.scenario },
        });
        back.searchParams.set("code", code);
      }
      response.writeHead(302, { Location: back.toString() });
      return response.end();
    }

    if (request.method === "POST" && url.pathname === "/token") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", async () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        const basic = request.headers.authorization?.startsWith("Basic ") ?? false;
        const refuse = (reason: string, status = 400) => {
          log.token.push({ ok: false, reason, usedBasicAuth: basic });
          send(response, status, { error: "invalid_grant", error_description: reason });
        };
        // Client authentication: the secret, by Basic auth as the provider's metadata asks.
        const expected = `Basic ${Buffer.from(`${options.clientId}:${options.clientSecret}`).toString("base64")}`;
        if (request.headers.authorization !== expected) return refuse("bad client credentials", 401);
        const issued = codes.get(form.get("code") ?? "");
        if (!issued) return refuse("unknown or already used code");
        codes.delete(form.get("code") as string); // one use only, as a real provider does
        if (form.get("redirect_uri") !== issued.redirectUri) return refuse("redirect_uri mismatch");
        const verifier = form.get("code_verifier") ?? "";
        if (createHash("sha256").update(verifier).digest("base64url") !== issued.challenge) return refuse("PKCE verifier does not match the challenge");
        if (issued.scenario.tokenStatus) return refuse("scripted failure", issued.scenario.tokenStatus);

        log.token.push({ ok: true, usedBasicAuth: basic });
        send(response, 200, { token_type: "Bearer", access_token: "unused", id_token: await mint(issued) });
      });
      return;
    }
    send(response, 404, { error: "not found" });
  });

  const mint = async (issued: Issued): Promise<string> => {
    const s = issued.scenario;
    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
      email: s.email === null ? undefined : (s.email ?? "someone@sso.test.helix.invalid"),
      email_verified: s.email_verified ?? true,
      name: s.name ?? "Some One",
      nonce: s.nonce === null ? undefined : (s.nonce ?? issued.nonce),
    };
    const jwt = new SignJWT(claims)
      .setSubject(s.sub ?? "subject-1")
      .setIssuer(s.iss ?? issuer)
      .setAudience(s.aud ?? issued.clientId)
      .setIssuedAt(now)
      .setExpirationTime(now + (s.expiresIn ?? 300));
    switch (s.signedBy ?? "provider") {
      case "provider":
        return jwt.setProtectedHeader({ alg: "RS256", kid: "real-key" }).sign(real.privateKey);
      case "stranger":
        // Same key id, different key: what an attacker would do.
        return jwt.setProtectedHeader({ alg: "RS256", kid: "real-key" }).sign(stranger.privateKey);
      case "hmac-with-public-key":
        // The classic confusion attack: "sign" with the public key as an HMAC secret.
        return jwt.setProtectedHeader({ alg: "HS256", kid: "real-key" }).sign(new TextEncoder().encode(JSON.stringify(publicJwk)));
      case "none": {
        const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
        const body = {
          ...claims, sub: s.sub ?? "subject-1", iss: s.iss ?? issuer, aud: s.aud ?? issued.clientId,
          iat: now, exp: now + (s.expiresIn ?? 300),
        };
        return `${part({ alg: "none", typ: "JWT" })}.${part(body)}.`;
      }
    }
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  state.port = (server.address() as { port: number }).port;
  issuer = `http://127.0.0.1:${state.port}`;

  return {
    issuer,
    log,
    /** What the next sign-in's ID token (or refusal) should look like. */
    script(scenario: Scenario) {
      state.scenario = scenario;
    },
    reset() {
      state.scenario = {};
      log.authorize.length = 0;
      log.token.length = 0;
      codes.clear();
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
