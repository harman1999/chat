"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

/** One-click values, in minutes; any whole number of minutes can be typed. */
const SESSION_PRESETS = [
  { minutes: 24 * 60, label: "24 hours" },
  { minutes: 7 * 24 * 60, label: "7 days" },
  { minutes: 30 * 24 * 60, label: "30 days" },
] as const;

const IDLE_PRESETS = [
  { minutes: 15, label: "15 min" },
  { minutes: 60, label: "1 hour" },
  { minutes: 8 * 60, label: "8 hours" },
  { minutes: 24 * 60, label: "24 hours" },
] as const;

/** The most either limit can be: one year. */
const MAX_MINUTES = 525_600;

/** 90 as "1 hour 30 min", for the line under the field. */
function spoken(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const parts = [days ? `${days} ${days === 1 ? "day" : "days"}` : "", hours ? `${hours} ${hours === 1 ? "hour" : "hours"}` : "", mins ? `${mins} min` : ""].filter(Boolean);
  return parts.join(" ") || "0 min";
}

/** A number of minutes typed in, saved on Enter or when you click away, with a few one-click values. */
function MinutesField({ id, label, saved, min, presets, disabled, onSave }: {
  id: string;
  label: string;
  saved: number;
  min: number;
  presets: readonly { minutes: number; label: string }[];
  disabled: boolean;
  onSave: (minutes: number) => Promise<void> | void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const minutes = Number(draft);
    setDraft(null);
    if (minutes === saved) return;
    if (!Number.isInteger(minutes) || minutes < min || minutes > MAX_MINUTES) {
      toast.error(`${label}: use a whole number of minutes from ${min} to ${MAX_MINUTES.toLocaleString()}`);
      return;
    }
    void onSave(minutes);
  };
  return (
    <div className={disabled ? "pointer-events-none opacity-60" : undefined}>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={MAX_MINUTES}
          step={1}
          className="w-28 tabular-nums"
          aria-label={`${label}, in minutes`}
          value={draft ?? String(saved)}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <span className="text-sm text-fg-muted">minutes</span>
      </div>
      <p className="mt-1 text-xs text-fg-muted">{draft === null ? spoken(saved) : "Press Enter or click away to save"}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {presets.map((preset) => (
          <Button
            key={preset.minutes}
            type="button"
            size="sm"
            variant={preset.minutes === saved ? "secondary" : "subtle"}
            onClick={() => {
              setDraft(null);
              if (preset.minutes !== saved) void onSave(preset.minutes);
            }}
          >
            {preset.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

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

  const current = data?.sessionTimeoutMinutes;
  const idle = data?.sessionIdleMinutes;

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

  const changeIdle = async (minutes: number) => {
    setIsSaving(true);
    try {
      await adminService.updateSettings({ sessionIdleMinutes: minutes });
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

  const change = async (minutes: number) => {
    setIsSaving(true);
    try {
      await adminService.updateSettings({ sessionTimeoutMinutes: minutes });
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
                <MinutesField id="session-length" label="Session length" saved={current ?? 720 * 60} min={5} presets={SESSION_PRESETS} disabled={isSaving} onSave={change} />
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
                <MinutesField id="session-idle" label="Sign out when inactive" saved={idle ?? 24 * 60} min={1} presets={IDLE_PRESETS} disabled={isSaving} onSave={changeIdle} />
              )
            }
          />
        </SettingSection>
      </div>
    </AdminPage>
  );
}
