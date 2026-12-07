"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Network, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { adminService } from "@/services";
import type { LdapDraft, LdapSettings as Saved, LdapUserCheck } from "@/services/adminService";
import { isApiError } from "@/services/http";

/** The two directories most people have. They fill the boxes; everything stays editable. */
const PRESETS: Record<string, Partial<LdapDraft>> = {
  "OpenLDAP / generic": {
    userFilter: "(&(objectClass=inetOrgPerson)(|(mail={{username}})(uid={{username}})))",
    emailAttribute: "mail",
    nameAttribute: "cn",
    titleAttribute: "title",
    departmentAttribute: "departmentNumber",
  },
  "Active Directory": {
    // People, not computers; and not accounts that are switched off.
    userFilter: "(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2))(|(mail={{username}})(userPrincipalName={{username}})))",
    emailAttribute: "mail",
    nameAttribute: "displayName",
    titleAttribute: "title",
    departmentAttribute: "department",
  },
};

const CHECK_EVERY = [
  { hours: 8, label: "8 hours" },
  { hours: 12, label: "12 hours" },
  { hours: 24, label: "1 day" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "1 week" },
];

const EMPTY: LdapDraft = {
  enabled: false, enforced: false, autoCreate: false, url: "ldaps://", startTls: false, caPem: null, bindDn: "", bindPassword: "",
  userBase: "", userFilter: PRESETS["OpenLDAP / generic"].userFilter as string, emailAttribute: "mail", nameAttribute: "cn",
  titleAttribute: "title", departmentAttribute: "departmentNumber", sessionHours: 24,
  groupBase: null, nestedGroups: false, roleMappings: [], defaultRoleId: null,
};

const message = (error: unknown, fallback: string) => (isApiError(error) ? error.message : fallback);

function LdapForm({ saved, allowInsecure }: { saved: Saved | null; allowInsecure: boolean }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<LdapDraft>(() => (saved ? { ...saved, bindPassword: "" } : EMPTY));
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [probe, setProbe] = useState({ username: "", password: "" });
  const [check, setCheck] = useState<{ ok: boolean; text: string; detail?: LdapUserCheck } | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const roles = useQuery({ queryKey: ["admin-roles"], queryFn: () => adminService.listRoles() });
  // The Owner role can never be given by a directory group.
  const grantable = (roles.data ?? []).filter((role) => role.kind !== "owner");

  const set = <K extends keyof LdapDraft>(key: K, value: LdapDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setResult(null);
  };
  // Several servers may be listed; STARTTLS is needed as soon as any of them is plain ldap://.
  const isLdaps = draft.url.split(/[\s,;]+/).filter(Boolean).every((address) => address.toLowerCase().startsWith("ldaps://"));
  const unencrypted = !isLdaps && !draft.startTls;
  const hasPassword = Boolean(draft.bindPassword) || Boolean(saved?.hasBindPassword);
  const canSave = !isSaving && draft.url.trim() && draft.bindDn.trim() && draft.userBase.trim() && draft.userFilter.trim() && hasPassword;

  const payload = (): LdapDraft => ({
    ...draft,
    url: draft.url.trim(),
    bindDn: draft.bindDn.trim(),
    userBase: draft.userBase.trim(),
    userFilter: draft.userFilter.trim(),
    caPem: draft.caPem?.trim() ? draft.caPem.trim() : null,
    titleAttribute: draft.titleAttribute?.trim() || null,
    departmentAttribute: draft.departmentAttribute?.trim() || null,
    groupBase: draft.groupBase?.trim() || null,
    roleMappings: draft.roleMappings.filter((mapping) => mapping.group.trim() && mapping.roleId).map((mapping) => ({ group: mapping.group.trim(), roleId: mapping.roleId })),
    bindPassword: draft.bindPassword || undefined,
    // Requiring a directory that is switched off would mean nothing.
    enforced: draft.enabled && draft.enforced,
  });

  const save = async () => {
    setIsSaving(true);
    try {
      await adminService.saveLdap(payload());
      await queryClient.invalidateQueries({ queryKey: ["admin-ldap"] });
      setDraft((current) => ({ ...current, bindPassword: "" }));
      toast.success("LDAP settings saved");
    } catch (error) {
      toast.error("Could not save the settings", { description: message(error, "Try again.") });
    } finally {
      setIsSaving(false);
    }
  };

  const test = async () => {
    setIsTesting(true);
    setResult(null);
    try {
      setResult({ ok: true, text: (await adminService.testLdap(payload())).message });
    } catch (error) {
      setResult({ ok: false, text: message(error, "Could not test the connection.") });
    } finally {
      setIsTesting(false);
    }
  };

  const testPerson = async () => {
    setIsChecking(true);
    setCheck(null);
    try {
      const found = await adminService.testLdapUser(payload(), probe.username.trim(), probe.password);
      if (!found.found) setCheck({ ok: false, text: "No one in the directory matches that name." });
      else if (found.passwordOk === false) setCheck({ ok: false, text: "Found them, but the directory refused that password.", detail: found });
      else setCheck({ ok: true, text: found.passwordOk ? "Found them, and the password works." : "Found them (no password was tried).", detail: found });
    } catch (error) {
      setCheck({ ok: false, text: message(error, "Could not check that person.") });
    } finally {
      setIsChecking(false);
      setProbe((current) => ({ ...current, password: "" }));
    }
  };

  return (
    <>
      <SettingRow
        label="Sign in with LDAP / Active Directory"
        description="People type their email and their directory password on the sign-in page. The directory checks it; Helix never stores it."
        htmlFor="ldap-enabled"
        control={<Switch id="ldap-enabled" checked={draft.enabled} onCheckedChange={(value) => set("enabled", value)} />}
      />

      <div className="grid gap-3.5 px-4 py-3.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-fg-subtle">
          Fill in the usual settings for:
          {Object.entries(PRESETS).map(([name, preset]) => (
            <Button key={name} variant="secondary" size="xs" onClick={() => setDraft((current) => ({ ...current, ...preset }))}>
              {name}
            </Button>
          ))}
        </div>

        <div className="grid gap-1.5 sm:max-w-xl">
          <Label htmlFor="ldap-url">Directory address</Label>
          <Input id="ldap-url" value={draft.url} placeholder="ldaps://directory.example.com" spellCheck={false} onChange={(event) => set("url", event.target.value)} />
          <p className="text-2xs text-fg-subtle">More than one server (up to 5)? List them with spaces between; the next is used when one is down.</p>
        </div>

        {!isLdaps && (
          <SettingRow
            label="Upgrade the connection with STARTTLS"
            description={allowInsecure ? "Without it passwords cross the network in clear text. This server allows that for a local trial only." : "Required for ldap:// addresses: without it passwords cross the network in clear text."}
            htmlFor="ldap-starttls"
            control={<Switch id="ldap-starttls" checked={draft.startTls} onCheckedChange={(value) => set("startTls", value)} />}
          />
        )}
        {unencrypted && !allowInsecure && (
          <p role="alert" className="flex items-start gap-1.5 text-2xs text-danger">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            An unencrypted connection is refused. Use ldaps://, or turn on STARTTLS.
          </p>
        )}

        <div className="grid gap-1.5 sm:max-w-xl">
          <Label htmlFor="ldap-ca">CA certificate (only if your directory uses a private authority)</Label>
          <textarea
            id="ldap-ca"
            value={draft.caPem ?? ""}
            rows={3}
            spellCheck={false}
            placeholder="-----BEGIN CERTIFICATE-----"
            onChange={(event) => set("caPem", event.target.value)}
            className="w-full rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg shadow-xs placeholder:text-fg-subtle hover:border-border-strong focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent/35"
          />
          <p className="text-2xs text-fg-subtle">Certificates are always checked: against the usual authorities, or this one.</p>
        </div>

        <div className="grid gap-1.5 sm:max-w-xl">
          <Label htmlFor="ldap-group-base">Where groups are (optional, to give roles by group)</Label>
          <Input id="ldap-group-base" value={draft.groupBase ?? ""} placeholder="ou=groups,dc=example,dc=com" spellCheck={false} onChange={(event) => set("groupBase", event.target.value)} />
          <p className="text-2xs text-fg-subtle">
            Someone&apos;s role is set at each sign-in from the groups they are in. If they are in several mapped groups they get the highest role. The Owner is never changed, and a group can never give the Owner role.
          </p>
        </div>
        {draft.groupBase?.trim() && (
          <label className="flex items-center gap-2 text-sm sm:max-w-xl">
            <input type="checkbox" checked={draft.nestedGroups} onChange={(event) => set("nestedGroups", event.target.checked)} />
            Include groups inside groups (a member of a group that is in a mapped group counts)
          </label>
        )}
        {draft.groupBase?.trim() && (
          <div className="grid gap-2 sm:max-w-xl" role="group" aria-label="Group to role mappings">
            {draft.roleMappings.map((mapping, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input aria-label={`Group ${index + 1}`} className="font-mono text-xs" value={mapping.group} placeholder="cn=helix-admins,ou=groups,dc=example,dc=com" spellCheck={false}
                  onChange={(event) => set("roleMappings", draft.roleMappings.map((m, i) => (i === index ? { ...m, group: event.target.value } : m)))} />
                <select aria-label={`Role for group ${index + 1}`} value={mapping.roleId} className="h-8 rounded-md border border-border bg-surface px-2 text-sm text-fg"
                  onChange={(event) => set("roleMappings", draft.roleMappings.map((m, i) => (i === index ? { ...m, roleId: event.target.value } : m)))}>
                  <option value="">Role…</option>
                  {grantable.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                </select>
                <Button variant="secondary" size="sm" onClick={() => set("roleMappings", draft.roleMappings.filter((_, i) => i !== index))}>Remove</Button>
              </div>
            ))}
            <div><Button variant="secondary" size="sm" onClick={() => set("roleMappings", [...draft.roleMappings, { group: "", roleId: "" }])}>Add a group</Button></div>
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              <Label htmlFor="ldap-default-role" className="text-xs">People in none of these groups</Label>
              <select id="ldap-default-role" value={draft.defaultRoleId ?? ""} className="h-8 rounded-md border border-border bg-surface px-2 text-sm text-fg" onChange={(event) => set("defaultRoleId", event.target.value || null)}>
                <option value="">keep their role</option>
                {grantable.map((role) => <option key={role.id} value={role.id}>become {role.name}</option>)}
              </select>
            </div>
          </div>
        )}

        <div className="grid gap-3 sm:max-w-xl sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="ldap-bind-dn">Service account</Label>
            <Input id="ldap-bind-dn" value={draft.bindDn} placeholder="cn=helix,ou=service,dc=example,dc=com" spellCheck={false} onChange={(event) => set("bindDn", event.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ldap-bind-password">Its password</Label>
            <Input
              id="ldap-bind-password"
              type="password"
              autoComplete="new-password"
              value={draft.bindPassword ?? ""}
              placeholder={saved?.hasBindPassword ? "Saved — leave blank to keep" : ""}
              onChange={(event) => set("bindPassword", event.target.value)}
            />
          </div>
          <p className="text-2xs text-fg-subtle sm:col-span-2">A read-only account that can search for people. It is used to find them; it never signs anyone in.</p>
        </div>

        <div className="grid gap-1.5 sm:max-w-xl">
          <Label htmlFor="ldap-base">Where people are (search base)</Label>
          <Input id="ldap-base" value={draft.userBase} placeholder="ou=people,dc=example,dc=com" spellCheck={false} onChange={(event) => set("userBase", event.target.value)} />
        </div>
        <div className="grid gap-1.5 sm:max-w-xl">
          <Label htmlFor="ldap-filter">How to find them (search filter)</Label>
          <Input id="ldap-filter" className="font-mono text-xs" value={draft.userFilter} spellCheck={false} onChange={(event) => set("userFilter", event.target.value)} />
          <p className="text-2xs text-fg-subtle">
            <code className="font-mono">{"{{username}}"}</code> is what the person types. To limit who can sign in, add a condition — for example a group:{" "}
            <code className="font-mono">(memberOf=cn=helix,ou=groups,dc=example,dc=com)</code>.
          </p>
        </div>

        <div className="grid gap-3 sm:max-w-xl sm:grid-cols-2">
          {(
            [
              ["emailAttribute", "Email attribute", "ldap-email"],
              ["nameAttribute", "Name attribute", "ldap-name"],
              ["titleAttribute", "Job title (optional)", "ldap-title"],
              ["departmentAttribute", "Department (optional)", "ldap-department"],
            ] as const
          ).map(([key, label, id]) => (
            <div key={key} className="grid gap-1.5">
              <Label htmlFor={id}>{label}</Label>
              <Input id={id} value={draft[key] ?? ""} spellCheck={false} onChange={(event) => set(key, event.target.value as never)} />
            </div>
          ))}
        </div>
      </div>

      <SettingRow
        label="Create accounts for people in the directory"
        description="Someone the directory vouches for who has no account yet gets one, as a Member, the first time they sign in. Narrow the filter above to who should be let in."
        htmlFor="ldap-auto"
        control={<Switch id="ldap-auto" checked={draft.autoCreate} onCheckedChange={(value) => set("autoCreate", value)} />}
      />
      <SettingRow
        label="Require the directory"
        description="Members can only sign in with their directory password; local passwords stop working. The owner can always use a password, in case the directory is down or misconfigured. Test a sign-in below first."
        htmlFor="ldap-enforced"
        control={<Switch id="ldap-enforced" checked={draft.enforced} disabled={!draft.enabled} onCheckedChange={(value) => set("enforced", value)} />}
      />
      <SettingRow
        label="Ask the directory again every"
        description="The directory is only asked at sign-in, so someone removed from it keeps access until their session ends. This bounds that for directory-managed people."
        control={
          <select
            aria-label="Ask the directory again every"
            value={draft.sessionHours}
            onChange={(event) => set("sessionHours", Number(event.target.value))}
            className="h-8 rounded-md border border-border bg-surface px-2 text-sm text-fg"
          >
            {CHECK_EVERY.some((option) => option.hours === draft.sessionHours) ? null : <option value={draft.sessionHours}>{draft.sessionHours} hours</option>}
            {CHECK_EVERY.map((option) => (
              <option key={option.hours} value={option.hours}>
                {option.label}
              </option>
            ))}
          </select>
        }
      />

      <div className="space-y-3 px-4 py-3.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" disabled={isTesting || !canSave} onClick={() => void test()}>
            {isTesting ? <Loader2 className="animate-spin" /> : <Network />}
            Test the connection
          </Button>
          {result && (
            <p role="status" className={`flex items-start gap-1.5 text-xs ${result.ok ? "text-success" : "text-danger"}`}>
              {result.ok ? <Check className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
              {result.text}
            </p>
          )}
        </div>

        <div className="rounded-md border border-border bg-surface-subtle p-3">
          <p className="mb-2 text-xs font-medium text-fg">Try a person</p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="grid gap-1">
              <Label htmlFor="ldap-probe-user" className="text-2xs">Email or username</Label>
              <Input id="ldap-probe-user" value={probe.username} className="w-56" spellCheck={false} onChange={(event) => setProbe((current) => ({ ...current, username: event.target.value }))} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="ldap-probe-pass" className="text-2xs">Password (optional)</Label>
              <Input id="ldap-probe-pass" type="password" autoComplete="off" value={probe.password} className="w-44" onChange={(event) => setProbe((current) => ({ ...current, password: event.target.value }))} />
            </div>
            <Button variant="secondary" size="sm" disabled={isChecking || !probe.username.trim() || !canSave} onClick={() => void testPerson()}>
              {isChecking && <Loader2 className="animate-spin" />}
              Check
            </Button>
          </div>
          <p className="mt-1.5 text-2xs text-fg-subtle">Nothing is saved and no one is signed in. The password is used once and not kept.</p>
          {check && (
            <div role="status" className="mt-2 text-xs">
              <p className={check.ok ? "text-success" : "text-danger"}>{check.text}</p>
              {check.detail?.found && (
                <dl className="mt-1.5 grid max-w-xl grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-2xs text-fg-muted">
                  <dt>Entry</dt><dd className="truncate font-mono">{check.detail.dn}</dd>
                  <dt>Email</dt><dd>{check.detail.email ?? <span className="text-danger">missing — they could not be matched to an account</span>}</dd>
                  <dt>Name</dt><dd>{check.detail.name ?? "—"}</dd>
                  <dt>Title</dt><dd>{check.detail.title ?? "—"}</dd>
                  <dt>Department</dt><dd>{check.detail.department ?? "—"}</dd>
                  {draft.groupBase?.trim() && (
                    <>
                      <dt>Groups</dt><dd className="truncate font-mono">{check.detail.groups ? (check.detail.groups.length ? check.detail.groups.join("; ") : "none") : "could not be read"}</dd>
                      <dt>Role</dt><dd>{check.detail.roleName ? `would become ${check.detail.roleName}` : "unchanged"}</dd>
                    </>
                  )}
                </dl>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex justify-end px-4 pb-4 sm:px-5">
        <Button variant="primary" size="sm" disabled={!canSave} onClick={() => void save()}>
          {isSaving && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </div>
    </>
  );
}

/** Administration → Authentication → LDAP / Active Directory. */
export function LdapSettings() {
  const { data, isPending } = useQuery({ queryKey: ["admin-ldap"], queryFn: () => adminService.ldapSettings() });
  return (
    <SettingSection
      title="LDAP / Active Directory"
      description="Let people sign in with the password they already have in your company directory. Pair it with automatic provisioning if you also want accounts removed when people leave."
    >
      {isPending || !data ? (
        <div className="space-y-3 px-4 py-4 sm:px-5">
          <Skeleton className="h-8 w-64 rounded-md" />
          <Skeleton className="h-8 w-96 rounded-md" />
        </div>
      ) : (
        // Keyed so the form starts from what was saved, and again after each save.
        <LdapForm key={JSON.stringify(data.settings)} saved={data.settings} allowInsecure={data.allowInsecure} />
      )}
    </SettingSection>
  );
}
