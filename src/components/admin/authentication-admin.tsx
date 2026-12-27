"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection } from "@/components/settings";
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

/** The most either limit can be: one year. It is stored in minutes whatever unit it was typed in. */
const MAX_MINUTES = 525_600;

type Unit = "minutes" | "hours" | "days" | "months";
/** Minutes in one of each. A month is 30 days. */
const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: 1_440, months: 43_200 };
const UNITS: Unit[] = ["minutes", "hours", "days", "months"];

/** The largest unit that holds the value exactly, so 1440 reads "1 day" and 90 reads "90 minutes". */
function unitFor(minutes: number): Unit {
  return [...UNITS].reverse().find((unit) => minutes >= UNIT_MINUTES[unit] && minutes % UNIT_MINUTES[unit] === 0) ?? "minutes";
}

/** A length of time typed as a number with a unit (minutes, hours, days, months), saved on Enter or when you click away. */
function MinutesField({ id, label, saved, min, disabled, onSave }: {
  id: string;
  label: string;
  saved: number;
  min: number;
  disabled: boolean;
  onSave: (minutes: number) => Promise<void> | void;
}) {
  const [draft, setDraft] = useState<{ text: string; unit: Unit } | null>(null);
  const savedUnit = unitFor(saved);
  const shown = draft ?? { text: String(saved / UNIT_MINUTES[savedUnit]), unit: savedUnit };

  const commit = () => {
    if (draft === null) return;
    const minutes = Number(draft.text) * UNIT_MINUTES[draft.unit];
    setDraft(null);
    if (minutes === saved) return;
    if (draft.text.trim() === "" || !Number.isInteger(minutes) || minutes < min || minutes > MAX_MINUTES) {
      toast.error(`${label}: use a whole length of time from ${min} ${min === 1 ? "minute" : "minutes"} up to a year (12 months)`);
      return;
    }
    void onSave(minutes);
  };

  /** Changing the unit keeps the length the same where it can (1440 minutes becomes 1 day); otherwise the number stays and waits to be saved. */
  const changeUnit = (unit: Unit) => {
    const total = Number(shown.text) * UNIT_MINUTES[shown.unit];
    const equivalent = total / UNIT_MINUTES[unit];
    setDraft({ text: Number.isFinite(equivalent) && Number.isInteger(equivalent) ? String(equivalent) : shown.text, unit });
    document.getElementById(id)?.focus();
  };

  return (
    <div className={disabled ? "pointer-events-none opacity-60" : undefined}>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          className="w-24 tabular-nums"
          aria-label={`${label}, amount`}
          value={shown.text}
          onChange={(event) => setDraft({ text: event.target.value, unit: shown.unit })}
          onBlur={(event) => {
            // Moving to the unit menu is not leaving the field.
            if (event.relatedTarget instanceof HTMLElement && event.relatedTarget.id === `${id}-unit`) return;
            commit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
        />
        <select
          id={`${id}-unit`}
          aria-label={`${label}, unit`}
          value={shown.unit}
          className="h-8 rounded-md border border-border bg-surface px-2 text-sm text-fg"
          onChange={(event) => changeUnit(event.target.value as Unit)}
        >
          {UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
        </select>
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
                <MinutesField id="session-length" label="Session length" saved={current ?? 720 * 60} min={5} disabled={isSaving} onSave={change} />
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
                <MinutesField id="session-idle" label="Sign out when inactive" saved={idle ?? 24 * 60} min={1} disabled={isSaving} onSave={changeIdle} />
              )
            }
          />
        </SettingSection>
      </div>
    </AdminPage>
  );
}
