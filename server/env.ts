/** Server-side configuration. Never imported from client components. */

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const env = {
  databaseUrl: required("DATABASE_URL", "postgresql://helix:helix@localhost:5434/helix"),
  redisUrl: required("REDIS_URL", "redis://localhost:6381"),
  sessionCookie: "helix_session",
  sessionTtlSeconds: 60 * 60 * 24 * 30,
  storageDir: process.env.STORAGE_DIR ?? "./.storage",
  /** Set S3_BUCKET (and the keys) to store files in S3 instead of on this disk. S3_ENDPOINT is for S3-compatible servers. */
  s3: process.env.S3_BUCKET
    ? {
        bucket: process.env.S3_BUCKET,
        region: process.env.S3_REGION || "us-east-1",
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
        endpoint: process.env.S3_ENDPOINT || undefined,
      }
    : undefined,
  /**
   * Servers that help browsers reach each other for calls. STUN finds a public address; people behind strict
   * firewalls also need TURN (set TURN_URL, TURN_USERNAME and TURN_CREDENTIAL). STUN_URL defaults to Google's.
   */
  stunUrl: process.env.STUN_URL || "stun:stun.l.google.com:19302",
  /**
   * With TURN_SECRET set (the `static-auth-secret` of coturn, `use-auth-secret`), every person gets their own username and password that
   * stop working after an hour; the secret itself never leaves the server. TURN_USERNAME and TURN_CREDENTIAL are the older way: one
   * credential shared with everyone signed in, for as long as the server is configured with it.
   */
  turn: process.env.TURN_URL
    ? { url: process.env.TURN_URL, username: process.env.TURN_USERNAME ?? "", credential: process.env.TURN_CREDENTIAL ?? "", secret: process.env.TURN_SECRET ?? "" }
    : undefined,
  /**
   * Encrypts outgoing OAuth client secrets and tokens at rest.
   *
   * Has a development fallback so the app runs from a clean checkout, but
   * rotating it makes every stored connection undecryptable — which is the
   * correct failure, since the alternative is silently trusting a default.
   */
  encryptionSecret: required("ENCRYPTION_SECRET", "helix-development-encryption-secret"),
  /**
   * Older ENCRYPTION_SECRET values (comma-separated) that stored data may still be encrypted
   * with. Used only to read; new values are always written with the current secret. See
   * server/lib/secrets.ts and README → Rotating ENCRYPTION_SECRET.
   */
  encryptionSecretsPrevious: (process.env.ENCRYPTION_SECRET_PREVIOUS ?? "").split(",").map((part) => part.trim()).filter(Boolean),
  /**
   * Allows outbound integrations to reach private addresses.
   *
   * Off by default, because a URL box that can reach the internal network is
   * server-side request forgery with a form around it. Self-hosted deployments
   * whose integrations genuinely live on the same private network turn it on
   * deliberately — and accept that anyone who can create a webhook can then
   * make this server talk to anything it can reach.
   */
  allowPrivateOutbound: process.env.OUTBOUND_ALLOW_PRIVATE === "true",
  /** Link previews (the server fetches pages that messages link to). On unless `LINK_PREVIEWS=off`. */
  linkPreviews: process.env.LINK_PREVIEWS !== "off",
  /** Inline message translation. Off (every request answers 503) unless a DeepL API key is set. */
  translateApiKey: process.env.DEEPL_API_KEY || undefined,
  translateApiUrl: process.env.DEEPL_API_URL || "https://api-free.deepl.com/v2/translate",
  /** How many uploads one person may have running at once (a browser sends them one after another). */
  uploadMaxConcurrentPerUser: Number(process.env.UPLOAD_MAX_CONCURRENT_PER_USER ?? 3),
  /** The most upload bytes being received at once, in total across people (each is held in memory, about twice over). */
  uploadInFlightBudgetBytes: Number(process.env.UPLOAD_INFLIGHT_BUDGET_MB ?? 300) * 1024 * 1024,
  /** Public origin, used to build webhook URLs shown to administrators. */
  publicUrl: process.env.PUBLIC_URL ?? "http://localhost:3000",
  wsPort: Number(process.env.WS_PORT ?? 3101),
  /** The address the gateway listens on. Unset: every interface (inside a container, where only the proxy can reach it). On a host with a proxy on the same machine set 127.0.0.1, so the gateway is not reachable around the proxy. */
  wsHost: process.env.WS_HOST || undefined,
  /**
   * How many reverse proxies sit between the internet and this app, each adding
   * the address it saw to X-Forwarded-For. The client's address is the entry
   * that many places from the right — the only one a client cannot choose.
   *
   * 0 means none are trusted: the header is ignored, because anyone can send it.
   * Left to the deployment: a request that skips the proxy tier and the app
   * would otherwise believe whatever address it was told.
   */
  trustedProxyHops: Math.max(0, Math.floor(Number(process.env.TRUSTED_PROXY_HOPS ?? (process.env.NODE_ENV === "production" ? 1 : 0))) || 0),
  /**
   * Outgoing mail. No host means no mail: features that need it say so rather
   * than pretending to send. Development points this at Mailpit (docker-compose),
   * a catch-all inbox, so nothing real is ever sent from a laptop.
   */
  smtpHost: process.env.SMTP_HOST || undefined,
  smtpPort: Number(process.env.SMTP_PORT ?? 587),
  /** Implicit TLS (port 465). Leave off for STARTTLS or a plain local inbox. */
  smtpSecure: process.env.SMTP_SECURE === "true",
  smtpUser: process.env.SMTP_USER || undefined,
  smtpPassword: process.env.SMTP_PASSWORD || undefined,
  mailFrom: process.env.MAIL_FROM ?? "Helix <no-reply@helix.local>",
  /**
   * Lets LDAP sign-in use an unencrypted connection (plain ldap:// with no STARTTLS). Off by
   * default: the directory password crosses the network in clear text. Only for a trial
   * against a local test directory.
   */
  ldapAllowInsecure: process.env.LDAP_ALLOW_INSECURE === "true",
  /**
   * How many zero bits the first sign-in puzzle needs (after three wrong passwords); it
   * grows by up to four with more failures. 16 is about a second in a browser. Lower it
   * only for tests.
   */
  powMinBits: Math.min(24, Math.max(8, Number(process.env.POW_MIN_BITS) || 16)),
  // No default workspace: sign-in finds the account by email across
  // workspaces and asks which one when there are several (auth/login).
};
