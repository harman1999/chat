"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { adminService } from "@/services";
import type { SamlServiceProvider, SamlSettings as Saved } from "@/services/adminService";
import { isApiError } from "@/services/http";

const parseDomains = (text: string) =>
  [...new Set(text.split(/[\s,;]+/).map((part) => part.trim().toLowerCase().replace(/^@/, "")).filter(Boolean))];

/** A pasted certificate, tidied: one per block, nothing but the certificates. */
const parseCerts = (text: string) => text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];

function CopyLine({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy", { description: "Select it and copy by hand." });
    }
  };
  return (
    <div className="mt-2">
      <p className="text-2xs text-fg-subtle">{label}</p>
      <div className="mt-1 flex gap-1.5">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-surface-raised px-2.5 py-1.5 font-mono text-xs text-fg">{value}</code>
        <Button variant="secondary" size="sm" onClick={() => void copy()}>
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

function SamlForm({ saved, sp }: { saved: Saved; sp: SamlServiceProvider }) {
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(saved.enabled);
  const [label, setLabel] = useState(saved.label);
  const [idpEntityId, setIdpEntityId] = useState(saved.idpEntityId);
  const [ssoUrl, setSsoUrl] = useState(saved.ssoUrl);
  const [certText, setCertText] = useState(saved.idpCerts.join("\n"));
  const [emailAttribute, setEmailAttribute] = useState(saved.emailAttribute);
  const [domainsText, setDomainsText] = useState(saved.allowedDomains.join(", "));
  const [autoCreate, setAutoCreate] = useState(saved.autoCreate);
  const [enforced, setEnforced] = useState(saved.enforced);
  const [isSaving, setIsSaving] = useState(false);

  const domains = parseDomains(domainsText);
  const certs = parseCerts(certText);
  const needsDomain = autoCreate && domains.length === 0;
  const canSave = !isSaving && label.trim() && idpEntityId.trim() && ssoUrl.trim() && certs.length > 0 && emailAttribute.trim() && !needsDomain;

  const save = async () => {
    setIsSaving(true);
    try {
      await adminService.saveSaml({
        enabled,
        label: label.trim(),
        idpEntityId: idpEntityId.trim(),
        ssoUrl: ssoUrl.trim(),
        idpCerts: certs,
        emailAttribute: emailAttribute.trim(),
        nameAttribute: saved.nameAttribute,
        allowedDomains: domains,
        autoCreate,
        enforced,
      });
      await queryClient.invalidateQueries({ queryKey: ["admin-saml"] });
      toast.success("SAML sign-in saved");
    } catch (error) {
      toast.error("Could not save", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <SettingSection
      title="SAML single sign-on"
      description="Let people sign in with a SAML 2.0 identity provider (Okta, Microsoft Entra, OneLogin, ADFS, Keycloak and others)."
    >
      <SettingRow
        label="Turn on SAML sign-in"
        description="Adds a button to the sign-in page. Passwords keep working unless you require single sign-on below."
        htmlFor="saml-enabled"
        control={<Switch id="saml-enabled" checked={enabled} onCheckedChange={setEnabled} />}
      />

      <SettingRow label="Details for your provider" description="Enter these when you add Helix as an application there, or import the metadata address.">
        <CopyLine label="Entity ID (audience)" value={sp.entityId} />
        <CopyLine label="Assertion consumer service URL (reply URL)" value={sp.acsUrl} />
        <p className="mt-2 text-2xs text-fg-subtle">Name ID format: email address. Sign the assertion or the response with SHA-256.</p>
      </SettingRow>

      <SettingRow label="Button text" description="Shown as “Sign in with …”." htmlFor="saml-label">
        <Input id="saml-label" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} className="mt-2 max-w-xs" />
      </SettingRow>

      <SettingRow label="Provider entity ID" description="Also called the issuer. From your provider's metadata." htmlFor="saml-entity">
        <Input id="saml-entity" value={idpEntityId} onChange={(e) => setIdpEntityId(e.target.value)} className="mt-2 max-w-xl" autoComplete="off" />
      </SettingRow>

      <SettingRow label="Sign-in URL" description="Where people are sent to sign in (the SSO URL, HTTP-Redirect binding). Must be https." htmlFor="saml-url">
        <Input id="saml-url" value={ssoUrl} placeholder="https://" onChange={(e) => setSsoUrl(e.target.value)} className="mt-2 max-w-xl" autoComplete="off" />
      </SettingRow>

      <SettingRow
        label="Signing certificate"
        description="The provider's public certificate (PEM, starting with BEGIN CERTIFICATE). Paste up to three, so a certificate can be rotated without a gap."
        htmlFor="saml-cert"
      >
        <textarea
          id="saml-cert"
          value={certText}
          rows={6}
          spellCheck={false}
          onChange={(e) => setCertText(e.target.value)}
          className="mt-2 w-full max-w-xl rounded-md border border-border bg-surface px-2.5 py-2 font-mono text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
        <p className="mt-1 text-2xs text-fg-subtle">{certs.length} certificate{certs.length === 1 ? "" : "s"} found.</p>
      </SettingRow>

      <SettingRow label="Email attribute" description="Which attribute holds the person's email. Often “email”, or a longer claim name." htmlFor="saml-email">
        <Input id="saml-email" value={emailAttribute} onChange={(e) => setEmailAttribute(e.target.value)} className="mt-2 max-w-md" autoComplete="off" />
      </SettingRow>

      <SettingRow
        label="Allowed email domains"
        description="Only people whose email ends in one of these can sign in this way for the first time. Leave empty to allow any."
        htmlFor="saml-domains"
      >
        <Input id="saml-domains" value={domainsText} placeholder="company.com" onChange={(e) => setDomainsText(e.target.value)} className="mt-2 max-w-md" />
      </SettingRow>

      <SettingRow
        label="Create accounts for new people"
        description="Someone with an allowed email who has no account yet gets one, as a Member. Needs at least one domain above."
        htmlFor="saml-auto"
        control={<Switch id="saml-auto" checked={autoCreate} onCheckedChange={setAutoCreate} />}
      >
        {needsDomain && <p className="mt-1 text-2xs text-danger">Add an allowed domain first.</p>}
      </SettingRow>

      <SettingRow
        label="Require SAML sign-in"
        description="Passwords stop working for everyone except the owner, who can always use one. Sign in once with SAML yourself first, so you know it works."
        htmlFor="saml-enforced"
        control={<Switch id="saml-enforced" checked={enforced} disabled={!enabled} onCheckedChange={setEnforced} />}
      />

      <div className="flex justify-end p-3.5 sm:px-4">
        <Button variant="primary" size="sm" disabled={!canSave} onClick={() => void save()}>
          {isSaving && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </div>
    </SettingSection>
  );
}

export function SamlSettings() {
  const { data, isPending } = useQuery({ queryKey: ["admin-saml"], queryFn: () => adminService.saml() });
  if (isPending || !data) return <Skeleton className="h-64 w-full rounded-lg" />;
  return <SamlForm key={JSON.stringify(data.settings)} saved={data.settings} sp={data.sp} />;
}
