"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Loader2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { adminService } from "@/services";
import { isApiError } from "@/services/http";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex max-w-2xl items-center gap-2">
      <code aria-label={label} className="min-w-0 flex-1 truncate rounded-md border border-border bg-surface-subtle px-2.5 py-1.5 font-mono text-xs text-fg">
        {value}
      </code>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(
            () => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            },
            () => toast.error("Could not copy", { description: "Select it and copy it by hand." }),
          );
        }}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

/**
 * Automatic provisioning (SCIM): the identity provider creates, updates and deactivates
 * people here by itself. Turning it on makes a token to paste into the provider; the token
 * is shown once. Each provider can have its own, up to five.
 */
export function ScimSettings() {
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({ queryKey: ["admin-scim"], queryFn: () => adminService.scimStatus() });
  const [fresh, setFresh] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [label, setLabel] = useState("");

  const make = async () => {
    setIsBusy(true);
    try {
      const made = await adminService.createScimToken(label.trim());
      setFresh(made.token);
      setLabel("");
      await queryClient.invalidateQueries({ queryKey: ["admin-scim"] });
    } catch (error) {
      toast.error("Could not make the token", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsBusy(false);
    }
  };

  const remove = async (id: string, name: string) => {
    setIsBusy(true);
    try {
      await adminService.revokeScimToken(id);
      setFresh(null);
      await queryClient.invalidateQueries({ queryKey: ["admin-scim"] });
      toast.success("Token removed", { description: `${name} stopped working at once.` });
    } catch (error) {
      toast.error("Could not remove it", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsBusy(false);
    }
  };

  const turnOff = async () => {
    setIsBusy(true);
    try {
      await adminService.revokeScimToken();
      setFresh(null);
      await queryClient.invalidateQueries({ queryKey: ["admin-scim"] });
      toast.success("Provisioning turned off", { description: "The token stopped working. People already created stay." });
    } catch (error) {
      toast.error("Could not turn it off", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <SettingSection
      title="Automatic provisioning (SCIM)"
      description="Let your identity provider (Okta, Microsoft Entra ID, OneLogin…) create people here, keep their details up to date, and deactivate them the moment they leave."
    >
      <SettingRow
        label="Provisioning"
        description={
          data?.enabled
            ? `On, with ${data.tokens.length} token${data.tokens.length === 1 ? "" : "s"}. Give each identity provider its own, so one can be removed without touching the others.`
            : "Off. Make a token to turn it on, then paste it and the address below into your provider."
        }
        control={
          isPending ? (
            <Skeleton className="h-8 w-32 rounded-md" />
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Input
                aria-label="Name for the new token"
                value={label}
                maxLength={60}
                placeholder="Provider, e.g. Okta"
                onChange={(event) => setLabel(event.target.value)}
                className="h-8 w-40"
              />
              <Button
                variant={data?.enabled ? "secondary" : "primary"}
                size="sm"
                disabled={isBusy || (data?.tokens.length ?? 0) >= (data?.maxTokens ?? 5)}
                onClick={() => void make()}
              >
                {isBusy ? <Loader2 className="animate-spin" /> : <KeyRound />}
                {data?.enabled ? "Add a token" : "Turn on"}
              </Button>
              {data?.enabled && (
                <Button variant="danger-ghost" size="sm" disabled={isBusy} onClick={() => void turnOff()}>
                  Turn all off
                </Button>
              )}
            </div>
          )
        }
      />

      {data?.tokens.map((token) => (
        <div key={token.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-5">
          <p className="min-w-0 text-xs text-fg">
            <span className="font-medium">{token.label || "Unnamed token"}</span>{" "}
            <code className="font-mono text-fg-subtle">{token.prefix}…</code>
            <span className="text-fg-subtle">
              {" "}· made {when(token.createdAt)}
              {token.createdBy ? ` by ${token.createdBy}` : ""} · {token.lastUsedAt ? `last used ${when(token.lastUsedAt)}` : "not used yet"}
            </span>
          </p>
          <Button variant="danger-ghost" size="sm" disabled={isBusy} onClick={() => void remove(token.id, token.label || token.prefix)}>
            Remove
          </Button>
        </div>
      ))}

      {fresh && (
        <div className="space-y-2.5 px-4 py-3.5 sm:px-5">
          <p className="flex items-start gap-1.5 text-xs text-fg">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
            <span>
              Copy the token now. <span className="font-medium">It is not shown again.</span> If it is lost, remove it and add another.
            </span>
          </p>
          <CopyField label="Provisioning token" value={fresh} />
        </div>
      )}

      {data?.enabled && (
        <div className="space-y-2 px-4 py-3.5 sm:px-5">
          <p className="text-xs font-medium text-fg">Address to give your provider (the SCIM base URL)</p>
          <CopyField label="SCIM base URL" value={data.baseUrl} />
          <p className="text-2xs leading-relaxed text-fg-subtle">
            Authentication: HTTP header token (Bearer). Supported: create, update, deactivate and search people by email or external id.
            New people are always <span className="font-medium text-fg-muted">Members</span> with no password of their own — they sign in through single
            sign-on, or choose one with “Forgot password”. <span className="font-medium text-fg-muted">Owners and administrators are never changed</span> by the
            provider, and “delete” only deactivates: messages and history stay. Groups the provider pushes become teams; roles are managed here, never by a group.
          </p>
        </div>
      )}
    </SettingSection>
  );
}
