"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { SegmentedControl, SettingRow, SettingSection } from "@/components/settings";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { adminService } from "@/services";
import { isApiError } from "@/services/http";
import { AdminPage } from "./admin-page";
import { LdapSettings } from "./ldap-settings";
import { ScimMappingSettings } from "./scim-mapping";
import { ScimSettings } from "./scim-settings";
import { SamlSettings } from "./saml-settings";
import { SsoSettings } from "./sso-settings";

/** Mirrors the server, which refuses shorter passwords whoever sets them. */
const MIN_PASSWORD_LENGTH = 12;

const SESSION_CHOICES = [
  { value: 24, label: "24 hours" },
  { value: 168, label: "7 days" },
  { value: 720, label: "30 days" },
] as const;

const IDLE_CHOICES = [
  { value: 1, label: "1 hour" },
  { value: 8, label: "8 hours" },
  { value: 24, label: "24 hours" },
  { value: 168, label: "7 days" },
] as const;

/**
 * Sign-in policy: only what the application really does.
 *
 * Email and password, plus single sign-on through OpenID Connect when it is set
 * up. There is no directory sync. The minimum length is fixed in the server, so it is
 * stated, not offered as a setting. Session length is real: it is stored on the
 * workspace and applied to every new sign-in.
 */
export function AuthenticationAdmin() {
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({
    queryKey: ["admin-settings"],
    queryFn: () => adminService.settings(),
  });
  const [isSaving, setIsSaving] = useState(false);

  const current = data?.sessionTimeoutHours;
  // A value set some other way (the API accepts any 1–8760) still shows, as it is.
  const options = SESSION_CHOICES.some((choice) => choice.value === current) || !current
    ? [...SESSION_CHOICES]
    : [...SESSION_CHOICES, { value: current, label: `${current} hours` }].sort((a, b) => a.value - b.value);

  const idle = data?.sessionIdleHours;
  const idleOptions = IDLE_CHOICES.some((choice) => choice.value === idle) || !idle
    ? [...IDLE_CHOICES]
    : [...IDLE_CHOICES, { value: idle, label: `${idle} hours` }].sort((a, b) => a.value - b.value);

  const usersQuery = useQuery({ queryKey: ["admin-users"], queryFn: () => adminService.listUsers() });
  const people = (usersQuery.data ?? []).filter((user) => user.status === "active" && !user.isBot);
  const withTwoFactor = people.filter((user) => user.twoFactorEnabled).length;

  const setPasskeysRequired = async (required: boolean) => {
    setIsSaving(true);
    try {
      await adminService.updateSettings({ passkeysRequired: required });
      await queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
      toast.success(required ? "Passkeys are now required" : "Passkeys are no longer required", {
        description: required
          ? "People without a passkey are asked to add one the next time they sign in. Sessions already open are not interrupted."
          : "People who added a passkey keep it.",
      });
    } catch (error) {
      toast.error("Could not change the passkey requirement", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsSaving(false);
    }
  };

  const setTwoFactorRequired = async (required: boolean) => {
    setIsSaving(true);
    try {
      await adminService.updateSettings({ twoFactorRequired: required });
      await queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
      toast.success(required ? "Two-factor is now required" : "Two-factor is no longer required", {
        description: required
          ? "People without it are asked to set it up the next time they sign in. Sessions already open are not interrupted."
          : "People who set it up keep using it unless they turn it off.",
      });
    } catch (error) {
      toast.error("Could not change the two-factor requirement", {
        description: isApiError(error) ? error.message : undefined,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const changeIdle = async (hours: number) => {
    setIsSaving(true);
    try {
      await adminService.updateSettings({ sessionIdleHours: hours });
      await queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
      toast.success("Automatic sign-out saved", {
        description: "Applies to everyone, including people signed in now: anyone away for longer than this is signed out on their next request.",
      });
    } catch (error) {
      toast.error("Could not save the automatic sign-out", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsSaving(false);
    }
  };

  const change = async (hours: number) => {
    setIsSaving(true);
    try {
      await adminService.updateSettings({ sessionTimeoutHours: hours });
      await queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
      toast.success("Session length saved", {
        description: "Applies to sign-ins from now on. Sessions already open keep their current expiry.",
      });
    } catch (error) {
      toast.error("Could not save the session length", {
        description: isApiError(error) ? error.message : undefined,
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <AdminPage title="Authentication" description="How people sign in to this workspace, and how long they stay signed in.">
      <div className="space-y-8">
        <SettingSection title="Sign-in" description="What people can use to get in.">
          <SettingRow
            label="Email and password"
            description="Always available to the owner. For everyone else it works unless single sign-on is required below."
          />
        </SettingSection>

        <SsoSettings />

        <SamlSettings />

        <LdapSettings />

        <ScimSettings />
        <ScimMappingSettings />

        <SettingSection
          title="Two-factor authentication"
          description="A code from an authenticator app, as well as the password. Anyone can turn it on in Settings → Profile; here you can require it."
        >
          <SettingRow
            label="Require two-factor for everyone"
            description={`People without it are asked to set it up before they can sign in. Does not apply to single sign-on, where your identity provider decides. ${
              usersQuery.isPending ? "" : `${withTwoFactor} of ${people.length} active people have it on now.`
            }`}
            control={
              isPending ? (
                <Skeleton className="h-5 w-8 rounded-full" />
              ) : (
                <Switch
                  aria-label="Require two-factor for everyone"
                  checked={data?.twoFactorRequired ?? false}
                  disabled={isSaving}
                  onCheckedChange={(checked) => void setTwoFactorRequired(checked)}
                />
              )
            }
          />
          <SettingRow
            label="Require a passkey for everyone"
            description="Stronger than an app code: a passkey cannot be phished. People without one add it at their next sign-in (they must prove their app code first, if they have one). It also counts as two-factor. Does not apply to single sign-on. Add your own passkey first, in Settings → Profile."
            control={
              isPending ? (
                <Skeleton className="h-5 w-8 rounded-full" />
              ) : (
                <Switch
                  aria-label="Require a passkey for everyone"
                  checked={data?.passkeysRequired ?? false}
                  disabled={isSaving}
                  onCheckedChange={(checked) => void setPasskeysRequired(checked)}
                />
              )
            }
          />
          <SettingRow
            label="Someone lost their phone"
            description="Open Users, find them, and choose Reset two-factor. They are signed out and can start again. If it is the owner, see the README."
          />
        </SettingSection>

        <SettingSection title="Passwords" description="Rules every password has to meet.">
          <SettingRow
            label="Minimum length"
            description="Fixed. It applies to passwords people choose and to ones an administrator sets."
            control={<span className="text-sm font-medium tabular-nums text-fg">{MIN_PASSWORD_LENGTH} characters</span>}
          />
        </SettingSection>

        <SettingSection title="Sessions" description="How long a sign-in lasts, and when inactivity ends it.">
          <SettingRow
            label="Session length"
            description="After this long, the person has to sign in again. It applies to sign-ins from now on; sessions already open keep their current expiry."
            control={
              isPending ? (
                <Skeleton className="h-8 w-64 rounded-md" />
              ) : (
                <div className={isSaving ? "pointer-events-none opacity-60" : undefined}>
                  <SegmentedControl
                    ariaLabel="Session length"
                    value={String(current ?? 720)}
                    onChange={(value) => void change(Number(value))}
                    options={options.map((option) => ({ value: String(option.value), label: option.label }))}
                  />
                </div>
              )
            }
          />
          <SettingRow
            label="Sign out when inactive"
            description="Someone who has done nothing for this long is signed out, on every device, and has to sign in again. It applies to everyone in the workspace, including people signed in now. Only owners and admins can change it."
            control={
              isPending ? (
                <Skeleton className="h-8 w-64 rounded-md" />
              ) : (
                <div className={isSaving ? "pointer-events-none opacity-60" : undefined}>
                  <SegmentedControl
                    ariaLabel="Sign out when inactive"
                    value={String(idle ?? 24)}
                    onChange={(value) => void changeIdle(Number(value))}
                    options={idleOptions.map((option) => ({ value: String(option.value), label: option.label }))}
                  />
                </div>
              )
            }
          />
        </SettingSection>
      </div>
    </AdminPage>
  );
}
