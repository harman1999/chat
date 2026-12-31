import { z } from "zod";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB } from "../../src/lib/upload-limit";
import { TRANSLATE_LANGUAGES } from "./translate";

/**
 * Request schemas for every endpoint that takes a body.
 *
 * Kept together so the shape of the API's input surface is reviewable in one
 * place, and so length caps are applied consistently rather than per-route.
 */

const shortText = z.string().trim().min(1).max(200);
const id = z.string().min(1).max(200);

export const loginSchema = z.object({
  /** An email address, or — for a workspace with a directory — the bare name the directory knows them by. */
  email: z.string().trim().max(320).refine((value) => (value.includes("@") ? z.string().email().safeParse(value).success : /^[A-Za-z0-9._-]{1,64}$/.test(value)), "Enter an email address or a username."),
  // Not `.min()`: the sign-in path must not disclose the password policy.
  password: z.string().min(1).max(512),
  /** Which workspace's account, by slug — needed only when the email has several. */
  workspace: z.string().trim().min(1).max(60).optional(),
  /** "Keep me signed in". Off: the session ends when the browser closes, or after 12 hours. */
  remember: z.boolean().default(true),
  /** The answer to the puzzle a previous reply asked for, after repeated wrong passwords. */
  pow: z.object({ id: z.string().min(1).max(40), nonce: z.string().min(1).max(16) }).optional(),
});

/* Two-factor. `code` is deliberately loose (6 digits or a recovery code), checked in the repo. */
const secondFactorCode = z.string().trim().min(1).max(32);
export const twoFactorChallengeSchema = z.object({ challenge: z.string().min(1).max(100) });
export const twoFactorVerifySchema = twoFactorChallengeSchema.extend({ code: secondFactorCode });
export const twoFactorPasswordSchema = z.object({ password: z.string().min(1).max(512) });
export const twoFactorCodeSchema = z.object({ code: secondFactorCode });
export const twoFactorConfirmSchema = z.object({ password: z.string().min(1).max(512), code: secondFactorCode });

/* Notifications on a phone or browser (Web Push). The browser's subscription, as it makes it. */
export const pushSubscribeSchema = z.object({
  subscription: z.object({
    endpoint: z.string().url().max(1000),
    keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  }),
});
/* Notifications on the native phone apps: the device token the app got from Firebase. */
export const deviceRegisterSchema = z.object({ platform: z.enum(["android", "ios"]), token: z.string().min(20).max(4096).regex(/^[A-Za-z0-9_:\-.]+$/) });
export const deviceRemoveSchema = z.object({ token: z.string().min(1).max(4096) });
export const pushRemoveSchema = z.object({ endpoint: z.string().url().max(1000) });

/* Passkeys. The browser's WebAuthn response is a nested object the library checks in full. */
const webauthnResponse = z.record(z.string(), z.unknown());
const passkeyName = z.string().trim().min(1).max(60);
export const passkeyRegisterSchema = z.object({ name: passkeyName, response: webauthnResponse });
export const passkeyRenameSchema = z.object({ name: passkeyName });
export const passkeyLoginSchema = z.object({
  token: z.string().min(1).max(100),
  response: webauthnResponse,
  remember: z.boolean().default(true),
});
export const passkeyEnrolSchema = z.object({ challenge: z.string().min(1).max(100), name: passkeyName, response: webauthnResponse });
export const passkeySecondFactorSchema = z.object({ challenge: z.string().min(1).max(100), response: webauthnResponse });

/* LDAP / Active Directory. Format rules that need more than a type are checked again in the route. */
const ldapAttribute = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/, "An attribute name is letters, digits and hyphens");
export const ldapSettingsSchema = z.object({
  enabled: z.boolean(),
  enforced: z.boolean(),
  autoCreate: z.boolean(),
  url: z.string().trim().min(1).max(700), // one address, or several separated by spaces
  startTls: z.boolean(),
  caPem: z.string().trim().max(20_000).nullable(),
  bindDn: z.string().trim().min(1).max(500),
  /** Omitted or empty keeps the saved one. */
  bindPassword: z.string().max(512).optional(),
  userBase: z.string().trim().min(1).max(500),
  userFilter: z.string().trim().min(3).max(500),
  emailAttribute: ldapAttribute,
  nameAttribute: ldapAttribute,
  titleAttribute: ldapAttribute.nullable(),
  departmentAttribute: ldapAttribute.nullable(),
  sessionHours: z.number().int().min(1).max(720),
  /** Where to look for the groups people are in; needed when there are role mappings. */
  groupBase: z.string().trim().min(1).max(500).nullable().default(null),
  nestedGroups: z.boolean().default(false),
  /** Which role a directory group gives. Checked again in the route (the role must exist, and not be the Owner's). */
  roleMappings: z.array(z.object({ group: z.string().trim().min(1).max(500), roleId: z.string().min(1).max(200) })).max(50).default([]),
  /** The role for people in none of the mapped groups; null leaves their role alone. */
  defaultRoleId: z.string().min(1).max(200).nullable().default(null),
});
export const ldapTestSchema = z.object({ settings: ldapSettingsSchema });
export const ldapTestUserSchema = z.object({
  settings: ldapSettingsSchema,
  username: z.string().trim().min(1).max(254),
  password: z.string().max(512).optional(),
});

/* SAML single sign-on. Certificate and address strength are checked again in the route. */
const samlName = z.string().trim().min(1).max(200).regex(/^[^\s<>"']+$/, "An attribute name has no spaces or quotes");
export const samlSettingsSchema = z.object({
  enabled: z.boolean(),
  label: z.string().trim().min(1).max(60),
  idpEntityId: z.string().trim().min(1).max(500),
  ssoUrl: z.string().trim().min(1).max(1000),
  idpCerts: z.array(z.string().trim().min(1).max(10_000)).min(1).max(3),
  emailAttribute: samlName,
  nameAttribute: samlName.nullable(),
  allowedDomains: z.array(z.string().trim().toLowerCase().min(1).max(253)).max(50),
  autoCreate: z.boolean(),
  enforced: z.boolean(),
});

export const pollSchema = z.object({
  options: z.array(z.string().trim().min(1).max(200)).min(2).max(10),
  closesAt: z.iso.datetime().nullish(),
  maxVotes: z.number().int().min(1).max(100_000).nullish(),
});

export const messageBodySchema = z.object({
  body: z.string().max(12_000).optional().default(""),
  threadRootId: id.nullish(),
  attachmentIds: z.array(id).max(10).optional(),
  poll: pollSchema.optional(),
});

export const pollVoteSchema = z.object({
  optionId: id,
});

export const translateSchema = z.object({
  targetLang: z.enum(TRANSLATE_LANGUAGES),
});

export const messageEditSchema = z.object({
  body: z.string().trim().min(1).max(12_000),
});

export const reactionSchema = z.object({
  // A single grapheme cluster, so the column cannot become a text dump — or `:name:` for a custom emoji
  // (which the route checks exists in this workspace).
  emoji: z.string().min(1).max(34),
  name: z.string().trim().min(1).max(64).optional(),
});

export const presenceSchema = z.object({
  status: z.enum(["online", "away", "dnd", "offline"]),
});

export const customStatusSchema = z
  .object({
    emoji: z.string().max(16).optional(),
    text: z.string().trim().max(100).optional(),
    expiresAt: z.iso.datetime().nullish(),
  })
  .nullable();

/** A name with no invisible or direction-changing characters: those make two different names look the same, or reorder what is shown. */
const visibleName = (max: number) =>
  shortText.max(max).refine((value) => !/[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/.test(value), {
    message: "A name cannot contain invisible or direction-changing characters",
  });

export const profileSchema = z.object({
  displayName: visibleName(64).optional(),
  fullName: visibleName(96).optional(),
  title: z.string().trim().max(96).optional(),
  department: z.string().trim().max(96).optional(),
  timezone: z.string().trim().max(64).optional(),
});

export const emailChangeSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  /** The current password: whoever controls the address controls sign-in. */
  password: z.string().min(1).max(512),
});

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export const ssoConfigSchema = z.object({
  enabled: z.boolean(),
  label: z.string().trim().min(1).max(40),
  issuer: z.string().trim().url().max(500),
  clientId: z.string().trim().min(1).max(300),
  /** Left out to keep the stored one; it is never sent back. */
  clientSecret: z.string().trim().min(1).max(2000).optional(),
  allowedDomains: z.array(z.string().trim().toLowerCase().regex(DOMAIN, "Not a valid domain")).max(20),
  autoCreate: z.boolean(),
  enforced: z.boolean(),
});

export const ssoTestSchema = z.object({
  issuer: z.string().trim().url().max(500),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email().max(320),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(10).max(200),
  newPassword: z.string().min(12, "Passwords must be at least 12 characters").max(512),
});

export const passwordSchema = z.object({
  currentPassword: z.string().min(1).max(512),
  newPassword: z.string().min(12, "Passwords must be at least 12 characters").max(512),
});

export const uploadTicketSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  sizeBytes: z.number().int().nonnegative().max(MAX_UPLOAD_BYTES),
  mimeType: z.string().trim().max(255).optional(),
});

/** A plain boolean flag, used by favourite / pin / save / follow. */
export const flagSchema = (key: string) => z.object({ [key]: z.boolean() });

export const roleAssignmentSchema = z.object({ roleId: id });
export const accountStatusSchema = z.object({
  status: z.enum(["active", "invited", "deactivated"]),
});

/* -------------------------------------------------------------------------- */
/*  jsonb documents                                                           */
/* -------------------------------------------------------------------------- */

const notificationLevel = z.enum(["all", "mentions", "none"]);

/**
 * Preferences are merged into a jsonb column with `||`. Without a closed schema
 * a client could write arbitrary keys and grow the document without bound, so
 * every field is enumerated and unknown keys are stripped.
 */
export const preferencesSchema = z
  .object({
    theme: z.enum(["light", "dark", "system"]),
    density: z.enum(["comfortable", "compact"]),
    language: z.string().trim().max(32),
    timezone: z.string().trim().max(64),
    // Strictly `#rrggbb` or null. The value ends up in a style property, so
    // nothing else — no names, no functions, no url() — is accepted.
    appearance: z.object({
      sidebarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
      topbarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
    }),
    messages: z.object({
      sendBehavior: z.enum(["enter", "mod_enter"]),
      use24HourTime: z.boolean(),
      showTypingIndicators: z.boolean(),
      showLinkPreviews: z.boolean(),
      groupConsecutive: z.boolean(),
    }),
    notifications: z.object({
      desktopEnabled: z.boolean(),
      playSound: z.boolean(),
      channelLevel: notificationLevel,
      directMessages: notificationLevel,
      threadReplies: z.boolean(),
      keywords: z.array(z.string().trim().min(1).max(64)).max(50),
      emailNotifications: z.boolean(),
      doNotDisturb: z.object({
        enabled: z.boolean(),
        from: z.string().regex(/^\d{2}:\d{2}$/),
        to: z.string().regex(/^\d{2}:\d{2}$/),
      }),
    }),
  })
  .partial();

/** Same reasoning as preferences: a closed set of keys for the settings blob. */
export const systemSettingsSchema = z
  .object({
    workspaceName: shortText.max(120),
    workspaceUrl: z.string().trim().max(253),
    defaultChannelIds: z.array(id).max(20),
    allowGuestAccounts: z.boolean(),
    allowPublicInvites: z.boolean(),
    restrictSignupDomain: z.boolean(),
    signupDomains: z.array(z.string().trim().min(1).max(253)).max(50),
    // Deleting is permanent, so nothing shorter than 30 days can be set: null or
    // 0 keeps everything, and a typo like 1 must not wipe a workspace.
    messageRetentionDays: z
      .number()
      .int()
      .max(36_500)
      .refine((days) => days === 0 || days >= 30, "Use 0 to keep forever, or at least 30 days")
      .nullable(),
    fileRetentionDays: z.number().int().min(0).max(36_500).nullable(),
    maxUploadMb: z.number().int().min(1).max(MAX_UPLOAD_MB),
    /** How long a sign-in lasts, in minutes (5 minutes to a year). */
    sessionTimeoutMinutes: z.number().int().min(5).max(525_600),
    /** Signed out after this many minutes without doing anything (1 minute to a year). */
    sessionIdleMinutes: z.number().int().min(1).max(525_600),
    /** The same two in whole hours: what older clients send. Stored as minutes. */
    sessionTimeoutHours: z.number().int().min(1).max(8_760),
    sessionIdleHours: z.number().int().min(1).max(8_760),
    /** Shown on the sign-in page, to anyone who opens it. */
    customDescriptionText: z.string().trim().max(500),
    /** The most people one team can hold. */
    maxUsersPerTeam: z.number().int().min(1).max(100_000),
    /** The longest a message can be, in characters. */
    maxMessageLength: z.number().int().min(50).max(12_000),
    twoFactorRequired: z.boolean(),
    passkeysRequired: z.boolean(),
    blockExecutableUploads: z.boolean(),
  })
  .partial();

export const createChannelSchema = z.object({
  // Channel names are referenced as #name, so the grammar is deliberately tight.
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, "Use lowercase letters, numbers, hyphens and underscores"),
  purpose: z.string().trim().max(250).optional().default(""),
  kind: z.enum(["public", "private"]).default("public"),
  memberIds: z.array(id).max(200).optional(),
  /** Create it inside a team, whose people are all added. Needs p_team_manage. */
  teamId: id.optional(),
});

export const createTeamSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(250).optional().default(""),
  /** People to add straight away. */
  memberIds: z.array(id).max(200).optional(),
});

export const updateTeamSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    description: z.string().trim().max(250),
  })
  .partial()
  .refine((patch) => patch.name !== undefined || patch.description !== undefined, "Nothing to change");

export const addTeamMembersSchema = z.object({
  userIds: z.array(id).min(1).max(200),
});

export const addMembersSchema = z.object({
  userIds: z.array(id).min(1).max(200),
});

export const shareChannelSchema = z.object({
  channelId: z.string().min(1).max(100),
  /** The address (slug) of the workspace to offer the channel to. */
  workspace: z.string().trim().min(1).max(100),
});
export const answerShareSchema = z.object({ accept: z.boolean() });

export const archiveSchema = z.object({ isArchived: z.boolean() });

/**
 * Creating an account directly, rather than inviting one into existence.
 *
 * The password is set by the administrator because there is no mail transport
 * to send a set-your-own link through — so it has a real minimum rather than a
 * nominal one, and the response never echoes it back.
 */
export const createUserSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  fullName: z.string().trim().min(1).max(120),
  password: z.string().min(12).max(200),
  // Derived from the name when omitted; the grammar matches @mention parsing.
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, "Use lowercase letters, numbers, dots, hyphens and underscores")
    .optional(),
  roleId: id.optional(),
  /** When this account stops working (a contractor, a guest). Left out for open-ended access. */
  accessExpiresAt: z.string().datetime({ offset: true }).optional(),
  title: z.string().trim().max(120).optional().default(""),
  department: z.string().trim().max(120).optional().default(""),
  timezone: z.string().trim().max(64).optional().default("UTC"),
  /** Public channels to join, by name. */
  channels: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  /** Guests only: keep them to exactly the channels they are put in now (see migration 0052). */
  lockChannels: z.boolean().optional(),
  /** Guests only: the most channels they may be in, counting the ones they are put in now (see migration 0053). */
  maxChannels: z.number().int().min(0).max(100).optional(),
});

/* -------------------------------------------------------------------------- */
/*  Integrations                                                              */
/* -------------------------------------------------------------------------- */

/** Same grammar as a person's username — a bot is mentioned the same way. */
const handle = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "Use lowercase letters, numbers, dots, hyphens and underscores");

/**
 * An outbound target.
 *
 * The URL shape is checked here; whether it resolves to a public address is
 * checked in `outbound.ts`, because that needs DNS and must be re-checked at
 * send time anyway.
 */
const targetUrl = z.string().trim().url().max(2_000).refine((value) => /^https?:\/\//i.test(value), "Must be an http or https address");

export const createBotSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  username: handle,
  description: z.string().trim().max(200).optional().default(""),
});

export const issueTokenSchema = z.object({
  name: z.string().trim().min(1).max(80).optional().default("Token"),
});

export const createIncomingWebhookSchema = z.object({
  name: z.string().trim().min(1).max(80),
  channelId: id,
  botUserId: id,
});

export const createOutgoingWebhookSchema = z.object({
  name: z.string().trim().min(1).max(80),
  channelId: id.nullable().optional().default(null),
  targetUrl,
  triggerWords: z
    .array(z.string().trim().toLowerCase().min(1).max(40))
    .max(20)
    .optional()
    .default([]),
  /** An outgoing OAuth connection whose token authenticates the delivery. */
  connectionId: id.nullable().optional().default(null),
});

export const createSlashCommandSchema = z.object({
  // Accepted with or without the leading slash; stored without.
  command: z
    .string()
    .trim()
    .toLowerCase()
    .transform((value) => value.replace(/^\//, ""))
    .pipe(z.string().min(1).max(40).regex(/^[a-z0-9][a-z0-9-]*$/, "Use lowercase letters, numbers and hyphens")),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(200).optional().default(""),
  usageHint: z.string().trim().max(80).optional().default(""),
  targetUrl,
  connectionId: id.nullable().optional().default(null),
});

export const runSlashCommandSchema = z.object({
  channelId: id,
  command: z.string().trim().toLowerCase().max(40),
  text: z.string().max(2_000).optional().default(""),
});

export const createOAuthAppSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(200).optional().default(""),
  // Matched exactly at authorize and token time, so each must be a full URL.
  redirectUris: z.array(targetUrl).min(1).max(10),
  scopes: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
});

export const createOAuthConnectionSchema = z.object({
  name: z.string().trim().min(1).max(80),
  provider: z.string().trim().max(80).optional().default(""),
  clientId: z.string().trim().min(1).max(200),
  clientSecret: z.string().min(1).max(500),
  authorizeUrl: targetUrl,
  tokenUrl: targetUrl,
  scopes: z.array(z.string().trim().min(1).max(80)).max(20).optional().default([]),
});

/** The body an incoming webhook accepts, modelled on what senders already emit. */
export const incomingWebhookPayloadSchema = z.object({
  text: z.string().trim().min(1).max(4_000),
  /** Overrides the bot's name for this message only. */
  username: z.string().trim().max(80).optional(),
});

/** Opening a direct message needs only the other person. */
export const openDirectMessageSchema = z.object({ userId: id });

export const createRoleSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).optional().default(""),
  /** Start from this role's permissions rather than from none. */
  copyFromRoleId: id.nullable().optional().default(null),
});

/** Edits to the role × permission matrix, applied together by one Save. */
export const permissionChangesSchema = z.object({
  changes: z
    .array(z.object({ roleId: id, permissionId: id, granted: z.boolean() }))
    .min(1)
    .max(500),
});

export const createInviteSchema = z.object({
  expiresInDays: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7),
  /** null for unlimited uses until it expires. */
  maxUses: z.number().int().min(1).max(1000).nullable().default(null),
  /** Addresses to email the link to. Optional: a link can still be shared by hand. */
  emails: z.array(z.string().trim().email().max(320)).max(20).default([]),
  /**
   * A guest link: whoever joins is a guest, in these public channels only (ids), and their access ends
   * `accessDays` days after they join. Needs guest accounts to be allowed.
   */
  guest: z
    .object({
      channelIds: z.array(z.string().min(1).max(200)).max(50).default([]),
      /** Private channels the link may bring a guest into, each one on purpose. Needs `confirmPrivate`. */
      privateChannelIds: z.array(z.string().min(1).max(200)).max(10).default([]),
      /** Says the person making the link knows it lets an outsider into private conversations. */
      confirmPrivate: z.boolean().default(false),
      /** Keep the guest to exactly these channels: nobody can add them to another (see migration 0052). */
      lockChannels: z.boolean().default(false),
      /** The most channels the guest may end up in, counting the ones the link brings them into (see migration 0053). */
      maxChannels: z.number().int().min(1).max(100).optional(),
      accessDays: z.number().int().min(1).max(365),
    })
    .optional(),
});

/** Joining through an invite link — the invitee chooses their own password. */
export const acceptInviteSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(12).max(200),
});

/** A sidebar category's name: 1 to 40 characters, no control characters. */
export const categoryName = z.string().trim().min(1).max(40).regex(/^[^\u0000-\u001f\u007f]+$/, "Remove the control characters");

export const legalHoldSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    reason: z.string().trim().max(1000).default(""),
    scope: z.enum(["workspace", "channels", "users"]),
    channelIds: z.array(z.string().min(1).max(200)).max(200).default([]),
    userIds: z.array(z.string().min(1).max(200)).max(200).default([]),
  })
  .refine((v) => v.scope !== "channels" || v.channelIds.length > 0, { message: "Pick at least one channel", path: ["channelIds"] })
  .refine((v) => v.scope !== "users" || v.userIds.length > 0, { message: "Pick at least one person", path: ["userIds"] });

export const dlpRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    builtin: z.string().min(1).max(40).optional(),
    pattern: z.string().max(200).optional(),
    action: z.enum(["block", "flag"]),
  })
  .refine((v) => (v.builtin === undefined) !== (v.pattern === undefined), { message: "Give a built-in detector or a pattern, not both", path: ["builtin"] });

export const dlpRulePatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  action: z.enum(["block", "flag"]).optional(),
  enabled: z.boolean().optional(),
});

export const scimMappingSchema = z.object({
  displayName: z.enum(["displayName", "formatted", "givenName", "ignore"]),
  fullName: z.enum(["name", "displayName", "ignore"]),
  title: z.enum(["title", "ignore"]),
  department: z.enum(["department", "ignore"]),
  email: z.enum(["userName", "emails"]),
});

export const scimPreviewSchema = z.object({ user: z.record(z.string(), z.unknown()), mapping: scimMappingSchema.optional() });

const dueDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "Not a real date");
const playbookSteps = z.array(z.string().trim().min(1).max(200)).min(1).max(30);
export const playbookSchema = z.object({ name: z.string().trim().min(1).max(80), steps: playbookSteps });
export const playbookPatchSchema = z.object({ name: z.string().trim().min(1).max(80).optional(), steps: playbookSteps.optional() })
  .refine((value) => value.name !== undefined || value.steps !== undefined, { message: "Nothing to change" });
export const playbookRunSchema = z.object({ playbookId: z.string().min(1).max(100), columnId: z.string().min(1).max(100).optional() });
const wfId = z.string().min(1).max(100);
const workflowTrigger = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message_keyword"), channelId: wfId, keyword: z.string().trim().min(1).max(60) }),
  z.object({ type: z.literal("card_moved"), channelId: wfId, columnId: wfId }),
  z.object({ type: z.literal("member_joined"), channelId: wfId }),
  // An emoji, or `:custom_name:`; left out for any reaction.
  z.object({ type: z.literal("reaction_added"), channelId: wfId, emoji: z.string().trim().min(1).max(40).optional() }),
  z.object({
    type: z.literal("schedule"),
    every: z.enum(["minutes", "hour", "day", "weekday", "week"]),
    /** HH:MM; for an hourly schedule only the minutes count, for "every N minutes" nothing does. */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("00:00"),
    /** For "minutes" only: 5, 10, 15 or 30. */
    interval: z.number().int().optional(),
    /** 0 = Sunday; only with a weekly schedule. */
    weekday: z.number().int().min(0).max(6).optional(),
    timeZone: z.string().min(1).max(64),
  }),
  z.object({ type: z.literal("webhook") }),
]);
const workflowConditions = z
  .array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text_contains"), value: z.string().trim().min(1).max(60) }),
      z.object({ type: z.literal("text_excludes"), value: z.string().trim().min(1).max(60) }),
      z.object({ type: z.literal("person_is"), userId: wfId }),
      z.object({ type: z.literal("person_is_not"), userId: wfId }),
    ]),
  )
  .max(3);
const workflowAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("post_message"), channelId: wfId, text: z.string().trim().min(1).max(2000) }),
  z.object({ type: z.literal("create_card"), channelId: wfId, columnId: wfId, title: z.string().trim().min(1).max(200) }),
  // An address outside; checked (and kept hidden afterwards) by the workflow routes.
  z.object({
    type: z.literal("call_url"),
    url: z.string().trim().min(1).max(600),
    text: z.string().trim().min(1).max(2000),
    // For a service that wants a login. Names are checked (with words) by the workflow routes; a value never holds a line break.
    headers: z.array(z.object({ name: z.string().trim().min(1).max(40), value: z.string().min(1).max(500).regex(/^[\x20-\x7e]+$/, "a header value is plain printable text") })).max(3).optional(),
    // "Log in first": fetch a token from another address, then send it with the call. (Its rules are checked, with words, by the workflow routes.)
    login: z
      .object({
        url: z.string().trim().min(1).max(600),
        format: z.enum(["json", "form", "basic"]),
        fields: z.array(z.object({ name: z.string().trim().min(1).max(40), value: z.string().min(1).max(500).regex(/^[\x20-\x7e]+$/, "a login value is plain printable text") })).min(1).max(5),
        tokenField: z.string().trim().min(1).max(100),
        header: z.string().trim().min(1).max(40).default("Authorization"),
        prefix: z.string().max(20).regex(/^[\x20-\x7e]*$/, "a prefix is plain printable text").default("Bearer "),
      })
      .optional(),
  }),
]);
const workflowActions = z.array(workflowAction).min(1).max(5);
/** "Otherwise": steps for when the trigger fired but the "only if" did not hold (none: do nothing). */
const workflowElseActions = z.array(workflowAction).max(5);
/** "Otherwise if": up to 5 more branches, tried in order; the first whose conditions hold is done. (Their size rules are checked, with words, by the workflow routes.) */
const workflowBranches = z.array(z.object({ conditions: workflowConditions, actions: z.array(workflowAction).max(5) })).max(5);
export const workflowSchema = z.object({
  name: z.string().trim().min(1).max(80),
  trigger: workflowTrigger,
  /** Only run if all of these hold; none means every time. */
  conditions: workflowConditions.default([]),
  actions: workflowActions,
  elseActions: workflowElseActions.default([]),
  branches: workflowBranches.default([]),
  enabled: z.boolean().default(true),
});
/** Any of these may be changed: the trigger and the steps are each replaced whole. */
export const workflowPatchSchema = z
  .object({ name: z.string().trim().min(1).max(80).optional(), enabled: z.boolean().optional(), trigger: workflowTrigger.optional(), conditions: workflowConditions.optional(), actions: workflowActions.optional(), elseActions: workflowElseActions.optional(), branches: workflowBranches.optional() })
  .refine((value) => Object.values(value).some((field) => field !== undefined), { message: "Nothing to change" });
export const boardCommentSchema = z.object({ body: z.string().trim().min(1).max(2000) });
export const boardColumnSchema = z.object({ name: z.string().trim().min(1).max(60) });
export const boardCardSchema = z.object({
  columnId: z.string().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000).default(""),
  assigneeIds: z.array(z.string().min(1).max(100)).max(50).default([]),
  dueDate: dueDate.nullable().default(null),
});
export const boardCardPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  assigneeIds: z.array(z.string().min(1).max(100)).max(50).optional(),
  dueDate: dueDate.nullable().optional(),
  columnId: z.string().min(1).max(100).optional(),
  position: z.number().int().min(0).max(1000).optional(),
}).refine((value) => value.position === undefined || value.columnId !== undefined, { message: "position needs columnId", path: ["position"] });
export const BOARD_LABEL_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export const boardLabelSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.enum(BOARD_LABEL_COLORS),
});
export const boardChecklistItemSchema = z.object({ text: z.string().trim().min(1).max(200) });
export const boardChecklistItemPatchSchema = z.object({ isDone: z.boolean() });
