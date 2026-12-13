"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, Loader2, Mail, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { channelService, inviteService } from "@/services";
import { useWorkspaceStore } from "@/store";
import type { InviteCreated } from "@/services/inviteService";
import { isApiError } from "@/services/http";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { InviteLink } from "@/types";

const EXPIRY = [
  { value: 1, label: "1 day" },
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
] as const;

const ACCESS = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
] as const;

const ROLE = [
  { value: "member", label: "Member" },
  { value: "guest", label: "Guest" },
] as const;

const USES = [
  { value: 1, label: "1 person" },
  { value: 10, label: "10 people" },
  { value: null, label: "No limit" },
] as const;

function Choice<T extends string | number | null>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-fg">{label}</p>
      <div className="flex gap-1" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex-1 rounded-md border px-2 py-1.5 text-xs transition-colors",
              value === option.value
                ? "border-accent bg-accent-subtle font-medium text-accent-subtle-fg"
                : "border-border text-fg-muted hover:bg-surface-hover hover:text-fg",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The same shape the server accepts; it checks again, this only saves a round trip. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Splits what was typed on commas, semicolons, spaces and new lines. */
function parseEmails(text: string): { valid: string[]; invalid: string[] } {
  const parts = [...new Set(text.split(/[\s,;]+/).map((part) => part.trim()).filter(Boolean))];
  return {
    valid: parts.filter((part) => EMAIL_PATTERN.test(part)),
    invalid: parts.filter((part) => !EMAIL_PATTERN.test(part)),
  };
}

const MAX_EMAILS = 20;

function describeUses(link: InviteLink): string {
  const guest = link.guest ? `guest · ${link.accessDays ?? "?"} days of access · ` : "";
  if (link.maxUses === null) return `${guest}${link.useCount} joined · no limit`;
  return `${guest}${link.useCount} of ${link.maxUses} used`;
}

/**
 * Invite people with a link.
 *
 * It makes a link; the invitee chooses their own name and password when they
 * open it. The inviter can share it however they like, or give addresses and
 * have it emailed to each. The full link is shown once either way.
 */
export function InvitePeopleDialog({
  open,
  onOpenChange,
  workspaceName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceName: string;
}) {
  const queryClient = useQueryClient();
  const [expiresInDays, setExpiresInDays] = useState<1 | 7 | 30>(7);
  const [maxUses, setMaxUses] = useState<number | null>(10);
  const [role, setRole] = useState<"member" | "guest">("member");
  const [accessDays, setAccessDays] = useState<number>(30);
  const [guestChannelIds, setGuestChannelIds] = useState<string[]>([]);
  // Private channels are offered separately, and only with an explicit "yes, an outsider may go in there".
  const [privateChannelIds, setPrivateChannelIds] = useState<string[]>([]);
  const [confirmPrivate, setConfirmPrivate] = useState(false);
  // Keep the guest to exactly these channels, so nobody can add them to another later.
  const [lockChannels, setLockChannels] = useState(false);
  const [capChannels, setCapChannels] = useState(false); // and/or at most this many channels in all
  const [maxChannels, setMaxChannels] = useState("3");
  const workspaceId = useWorkspaceStore((state) => state.workspaceId);
  // A guest link names public channels; those the inviter can see are offered.
  const { data: channels } = useQuery({
    queryKey: ["channels", workspaceId],
    queryFn: () => channelService.listChannels(workspaceId),
    enabled: open && role === "guest" && Boolean(workspaceId),
  });
  const publicChannels = (channels ?? []).filter((channel) => channel.kind === "public" && !channel.isArchived);
  // Only private channels the inviter is in (the list is of their own channels): a link cannot open a conversation they cannot read.
  const privateChannels = (channels ?? []).filter((channel) => channel.kind === "private" && !channel.isArchived);
  const [url, setUrl] = useState<string | null>(null);
  const [emailsText, setEmailsText] = useState("");
  const [outcome, setOutcome] = useState<InviteCreated | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null);

  const { data: links, isPending } = useQuery({
    queryKey: ["invite-links"],
    queryFn: () => inviteService.listActive(),
    enabled: open,
  });

  const { valid: emails, invalid: badEmails } = parseEmails(emailsText);
  const tooMany = emails.length > MAX_EMAILS;

  const create = useMutation({
    mutationFn: () =>
      inviteService.create({
        expiresInDays,
        maxUses,
        emails,
        ...(role === "guest" ? { guest: { channelIds: guestChannelIds, privateChannelIds, confirmPrivate: privateChannelIds.length > 0 && confirmPrivate, accessDays, lockChannels, ...(capChannels && /^\d{1,3}$/.test(maxChannels) ? { maxChannels: Number(maxChannels) } : {}) } } : {}),
      }),
    onSuccess: async (result) => {
      setUrl(result.url);
      setOutcome(result);
      setCopied(false);
      if (result.emailed.length > 0) {
        toast.success(`Invitation emailed to ${result.emailed.length} ${result.emailed.length === 1 ? "person" : "people"}`);
      }
      await queryClient.invalidateQueries({ queryKey: ["invite-links"] });
    },
    onError: (error) =>
      toast.error("Could not create the link", {
        description: isApiError(error) ? error.message : undefined,
      }),
  });

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success("Invite link copied");
    } catch {
      toast.error("Could not copy", { description: "Select the link and copy it manually." });
    }
  };

  const askToRevoke = (link: InviteLink) =>
    setConfirm({
      title: "Turn off this invite link?",
      destructive: true,
      confirmLabel: "Yes, turn off",
      cancelLabel: "No",
      description: (
        <>
          Anyone who has it will no longer be able to join with it. People who already joined
          keep their accounts.
        </>
      ),
      onConfirm: async () => {
        try {
          await inviteService.revoke(link.id);
          await queryClient.invalidateQueries({ queryKey: ["invite-links"] });
          toast.success("Invite link turned off");
        } catch (error) {
          toast.error("Could not turn it off", {
            description: isApiError(error) ? error.message : undefined,
          });
          throw error;
        }
      },
    });

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          // The URL is shown once; closing forgets it, as the server already has.
          if (!next) {
            setUrl(null);
            setOutcome(null);
            setEmailsText("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Invite people to {workspaceName}</DialogTitle>
            <DialogDescription>
              Create a link and share it, or email it straight to people. Whoever opens it chooses
              their own name and password, and joins as {role === "guest" ? "a Guest" : "a Member"}.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 px-5 py-4">
            <Choice label="Invite as" options={ROLE} value={role} onChange={setRole} />
            {role === "guest" && (
              <div className="space-y-3 rounded-md border border-border bg-surface-raised p-3">
                <Choice label="Their access ends" options={ACCESS} value={accessDays} onChange={setAccessDays} />
                <p className="-mt-1 text-2xs text-fg-subtle">Counted from the day they join, not from today.</p>
                <fieldset className="space-y-1">
                  <legend className="text-xs font-medium text-fg">Channels they can use</legend>
                  {publicChannels.length === 0 ? (
                    <p className="text-2xs text-fg-subtle">No public channels to offer. You can add them to channels after they join.</p>
                  ) : (
                    <ul className="max-h-28 space-y-0.5 overflow-y-auto scrollbar-thin">
                      {publicChannels.map((channel) => (
                        <li key={channel.id}>
                          <label className="flex items-center gap-2 text-xs text-fg">
                            <input
                              type="checkbox"
                              checked={guestChannelIds.includes(channel.id)}
                              onChange={(event) =>
                                setGuestChannelIds((current) =>
                                  event.target.checked ? [...current, channel.id] : current.filter((id) => id !== channel.id),
                                )
                              }
                            />
                            <span className="truncate">#{channel.name}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-2xs text-fg-subtle">They see only these channels and the people in them. Guest accounts must be allowed under Administration → System.</p>
                </fieldset>
                <label className="flex items-start gap-2 text-2xs text-fg">
                  <input type="checkbox" className="mt-0.5" checked={lockChannels} onChange={(event) => setLockChannels(event.target.checked)} />
                  <span>Keep them to these channels only: nobody, including members, can add them to another channel later.</span>
                </label>
                <div className="flex flex-wrap items-center gap-2 text-2xs text-fg">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={capChannels} onChange={(event) => setCapChannels(event.target.checked)} />
                    <span>Let them be in at most</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    value={maxChannels}
                    disabled={!capChannels}
                    aria-label="Most channels"
                    onChange={(event) => setMaxChannels(event.target.value)}
                    className="h-7 w-16 rounded-md border border-border bg-surface px-2 text-xs text-fg disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <span>channels in all, including the ones above.</span>
                </div>
                {privateChannels.length > 0 && (
                  <fieldset className="space-y-1 rounded-md border border-warning/40 bg-warning/5 p-2">
                    <legend className="px-1 text-xs font-medium text-fg">Private channels (optional)</legend>
                    <ul className="max-h-24 space-y-0.5 overflow-y-auto scrollbar-thin">
                      {privateChannels.map((channel) => (
                        <li key={channel.id}>
                          <label className="flex items-center gap-2 text-xs text-fg">
                            <input
                              type="checkbox"
                              checked={privateChannelIds.includes(channel.id)}
                              onChange={(event) => {
                                setPrivateChannelIds((current) => (event.target.checked ? [...current, channel.id] : current.filter((id) => id !== channel.id)));
                                if (!event.target.checked) setConfirmPrivate(false);
                              }}
                            />
                            <span className="truncate">#{channel.name}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                    {privateChannelIds.length > 0 && (
                      <label className="flex items-start gap-2 pt-1 text-2xs text-fg">
                        <input type="checkbox" className="mt-0.5" checked={confirmPrivate} onChange={(event) => setConfirmPrivate(event.target.checked)} />
                        <span>
                          I understand that anyone who uses this link joins {privateChannelIds.length === 1 ? "this private channel" : "these private channels"} and can read what is said there.
                          It only works while I am still a member.
                        </span>
                      </label>
                    )}
                  </fieldset>
                )}
              </div>
            )}
            <Choice label="Link expires after" options={EXPIRY} value={expiresInDays} onChange={setExpiresInDays} />
            <Choice label="Can be used by" options={USES} value={maxUses} onChange={setMaxUses} />

            {!url && (
              <div className="space-y-1.5">
                <label htmlFor="invite-emails" className="text-xs font-medium text-fg">
                  Email it to <span className="font-normal text-fg-subtle">(optional)</span>
                </label>
                <textarea
                  id="invite-emails"
                  value={emailsText}
                  rows={2}
                  placeholder="ada@company.com, grace@company.com"
                  aria-invalid={badEmails.length > 0 || tooMany}
                  onChange={(event) => setEmailsText(event.target.value)}
                  className="w-full resize-none rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm text-fg shadow-xs transition-colors placeholder:text-fg-subtle hover:border-border-strong focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[color-mix(in_oklch,var(--accent)_35%,transparent)] aria-invalid:border-danger"
                />
                {badEmails.length > 0 && (
                  <p className="text-2xs text-danger">Not an email address: {badEmails.join(", ")}</p>
                )}
                {tooMany && <p className="text-2xs text-danger">At most {MAX_EMAILS} addresses at a time.</p>}
              </div>
            )}

            {url ? (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-fg">Your invite link</p>
                <div className="flex gap-1.5">
                  <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-surface-raised px-2.5 py-1.5 font-mono text-xs text-fg">
                    {url}
                  </code>
                  <Button variant="primary" size="sm" onClick={() => void copy()}>
                    {copied ? <Check /> : <Copy />}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
                <p className="text-2xs text-fg-subtle">
                  Copy it now — for security it is only shown this once.
                </p>
                {outcome && (outcome.emailed.length > 0 || outcome.failed.length > 0 || outcome.alreadyMembers.length > 0) && (
                  <ul className="space-y-0.5 pt-1 text-2xs">
                    {outcome.emailed.length > 0 && (
                      <li className="text-fg-muted">Emailed: {outcome.emailed.join(", ")}</li>
                    )}
                    {outcome.failed.length > 0 && (
                      <li className="text-danger">Could not email: {outcome.failed.join(", ")} — send them the link yourself.</li>
                    )}
                    {outcome.alreadyMembers.length > 0 && (
                      <li className="text-fg-muted">Already in this workspace: {outcome.alreadyMembers.join(", ")}</li>
                    )}
                  </ul>
                )}
              </div>
            ) : (
              <Button
                variant="primary"
                size="sm"
                className="w-full"
                disabled={create.isPending || badEmails.length > 0 || tooMany || (role === "guest" && privateChannelIds.length > 0 && !confirmPrivate)}
                onClick={() => create.mutate()}
              >
                {create.isPending ? <Loader2 className="animate-spin" /> : emails.length > 0 ? <Mail /> : <Link2 />}
                {emails.length > 0
                  ? `Create link and email ${emails.length} ${emails.length === 1 ? "person" : "people"}`
                  : "Create invite link"}
              </Button>
            )}

            <div className="space-y-1.5 border-t border-border pt-3">
              <p className="text-2xs font-semibold uppercase tracking-[0.06em] text-fg-subtle">
                Active links
              </p>
              {isPending ? (
                <p className="py-2 text-xs text-fg-subtle">Loading…</p>
              ) : !links?.length ? (
                <p className="py-2 text-xs text-fg-subtle">No active invite links.</p>
              ) : (
                <ul className="max-h-40 divide-y divide-border overflow-y-auto scrollbar-thin">
                  {links.map((link) => (
                    <li key={link.id} className="flex items-center gap-2 py-1.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-2xs text-fg">{link.tokenPrefix}…</p>
                        <p className="truncate text-2xs text-fg-subtle">
                          {describeUses(link)} · expires {formatRelative(link.expiresAt)} · by{" "}
                          {link.createdByName}
                        </p>
                      </div>
                      <Button
                        variant="danger-ghost"
                        size="icon-sm"
                        aria-label="Turn off this invite link"
                        onClick={() => askToRevoke(link)}
                      >
                        <Trash2 />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog options={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}
