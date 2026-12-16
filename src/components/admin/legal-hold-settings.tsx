"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Scale } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection, SettingSelect } from "@/components/settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { adminService } from "@/services";
import { isApiError } from "@/services/http";
import type { LegalHold } from "@/types";

const SCOPES: { value: LegalHold["scope"]; label: string }[] = [
  { value: "workspace", label: "Everything in the workspace" },
  { value: "channels", label: "Specific channels" },
  { value: "users", label: "Specific people's messages" },
];

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/**
 * Legal holds: while one is active, what it covers cannot be deleted — not by the retention period, and
 * not by the people who wrote it. Edits and deletions are still allowed to look as though they happened,
 * but the earlier words and any files are kept.
 */
export function LegalHoldSettings() {
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({ queryKey: ["admin-legal-holds"], queryFn: () => adminService.legalHolds() });
  const channels = useQuery({ queryKey: ["admin-channels"], queryFn: () => adminService.listChannels() });
  const users = useQuery({ queryKey: ["admin-users"], queryFn: () => adminService.listUsers() });
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null);
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [scope, setScope] = useState<LegalHold["scope"]>("workspace");
  const [picked, setPicked] = useState<string[]>([]);
  const [isBusy, setIsBusy] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-legal-holds"] });
  const options = scope === "channels" ? (channels.data ?? []).map((c) => ({ id: c.id, label: `#${c.name}` })) : (users.data ?? []).map((u) => ({ id: u.id, label: u.displayName }));

  const place = async () => {
    setIsBusy(true);
    try {
      await adminService.placeLegalHold({
        name: name.trim(), reason: reason.trim(), scope,
        channelIds: scope === "channels" ? picked : [], userIds: scope === "users" ? picked : [],
      });
      setName(""); setReason(""); setPicked([]);
      await refresh();
      toast.success("Legal hold placed");
    } catch (error) {
      toast.error("Could not place the hold", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsBusy(false);
    }
  };

  const release = (hold: LegalHold) =>
    setConfirm({
      title: `Release "${hold.name}"?`,
      destructive: true,
      confirmLabel: "Yes, release",
      cancelLabel: "No",
      description: <>What this hold covers can be deleted again, including by the retention period, within the hour.</>,
      onConfirm: async () => {
        try {
          await adminService.releaseLegalHold(hold.id);
          await refresh();
        } catch (error) {
          toast.error("Could not release the hold", { description: isApiError(error) ? error.message : undefined });
        }
      },
    });

  const canPlace = name.trim().length > 0 && (scope === "workspace" || picked.length > 0);

  return (
    <SettingSection title="Legal holds" description="Stop deletion of messages and files while they may be needed as evidence.">
      <ConfirmDialog options={confirm} onClose={() => setConfirm(null)} />
      <SettingRow label="Name" htmlFor="hold-name" description="What this hold is for, e.g. a case reference."
        control={<Input id="hold-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />} />
      <SettingRow label="Reason" htmlFor="hold-reason" description="Optional."
        control={<Input id="hold-reason" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />} />
      <SettingRow label="Covers" htmlFor="hold-scope"
        control={
          <SettingSelect id="hold-scope" value={scope} onChange={(e) => { setScope(e.target.value as LegalHold["scope"]); setPicked([]); }}>
            {SCOPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </SettingSelect>
        } />
      {scope !== "workspace" && (
        <div role="group" aria-label={scope === "channels" ? "Channels to hold" : "People to hold"} className="max-h-48 max-w-2xl space-y-1 overflow-y-auto rounded-md border border-border p-2">
          {options.map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={picked.includes(o.id)}
                onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, o.id] : cur.filter((id) => id !== o.id)))} />
              {o.label}
            </label>
          ))}
        </div>
      )}
      <Button onClick={() => void place()} disabled={!canPlace || isBusy}>
        {isBusy ? <Loader2 className="animate-spin" /> : <Scale />} Place hold
      </Button>

      {isPending ? <Skeleton className="h-16 max-w-2xl" /> : (
        <ul className="max-w-2xl divide-y divide-border rounded-md border border-border" aria-label="Legal holds">
          {data?.holds.length === 0 && <li className="p-3 text-sm text-fg-muted">No holds.</li>}
          {data?.holds.map((hold) => (
            <li key={hold.id} className="flex items-start justify-between gap-3 p-3 text-sm">
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-medium">{hold.name}
                  <Badge>{hold.releasedAt ? "Released" : "Active"}</Badge></div>
                <div className="text-xs text-fg-muted">
                  {SCOPES.find((s) => s.value === hold.scope)?.label} · {hold.messages.toLocaleString()} messages · placed {when(hold.createdAt)}
                  {hold.createdByName ? ` by ${hold.createdByName}` : ""}
                  {hold.releasedAt ? ` · released ${when(hold.releasedAt)}` : ""}
                </div>
                {hold.reason && <div className="mt-1 text-xs">{hold.reason}</div>}
              </div>
              {!hold.releasedAt && <Button variant="secondary" size="sm" onClick={() => release(hold)}>Release</Button>}
            </li>
          ))}
        </ul>
      )}
    </SettingSection>
  );
}
