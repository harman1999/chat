"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection, SettingSelect } from "@/components/settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { adminService } from "@/services";
import { isApiError } from "@/services/http";
import type { DlpRule } from "@/types";

/**
 * Data-loss prevention: rules that look at what people send. A rule can block a message (the sender is
 * told why and nothing is posted) or only flag it (it is posted, and the audit log notes it). The matched
 * text is never logged. Messages, edits, webhook posts and command replies are all checked.
 */
export function DlpSettings() {
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({ queryKey: ["admin-dlp"], queryFn: () => adminService.dlpRules() });
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<DlpRule["action"]>("block");
  const [isBusy, setIsBusy] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-dlp"] });
  const fail = (title: string) => (error: unknown) => toast.error(title, { description: isApiError(error) ? error.message : undefined });
  const custom = source === "custom";
  const canAdd = name.trim().length > 0 && source !== "" && (!custom || pattern.trim().length > 0);

  const add = async () => {
    setIsBusy(true);
    try {
      await adminService.addDlpRule({ name: name.trim(), action, ...(custom ? { pattern: pattern.trim() } : { builtin: source }) });
      setName(""); setSource(""); setPattern("");
      await refresh();
    } catch (error) {
      fail("Could not add the rule")(error);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <SettingSection title="Data-loss prevention" description="Block or flag messages that contain sensitive data, such as card numbers or keys.">
      <SettingRow label="What to look for" htmlFor="dlp-source"
        control={
          <SettingSelect id="dlp-source" value={source} onChange={(e) => {
            setSource(e.target.value);
            const label = data?.builtins.find((b) => b.id === e.target.value)?.label;
            if (label && !name) setName(label);
          }}>
            <option value="">Choose…</option>
            {data?.builtins.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            <option value="custom">A pattern I write</option>
          </SettingSelect>
        } />
      {custom && (
        <SettingRow label="Pattern" htmlFor="dlp-pattern" description="A regular expression, not case-sensitive. Up to 200 characters."
          control={<Input id="dlp-pattern" value={pattern} maxLength={200} onChange={(e) => setPattern(e.target.value)} />} />
      )}
      <SettingRow label="Name" htmlFor="dlp-name"
        control={<Input id="dlp-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />} />
      <SettingRow label="When found" htmlFor="dlp-action"
        control={
          <SettingSelect id="dlp-action" value={action} onChange={(e) => setAction(e.target.value as DlpRule["action"])}>
            <option value="block">Block the message</option>
            <option value="flag">Allow it, and note it in the audit log</option>
          </SettingSelect>
        } />
      <Button onClick={() => void add()} disabled={!canAdd || isBusy}>
        {isBusy ? <Loader2 className="animate-spin" /> : <ShieldAlert />} Add rule
      </Button>

      {isPending ? <Skeleton className="h-16 max-w-2xl" /> : (
        <ul className="max-w-2xl divide-y divide-border rounded-md border border-border" aria-label="Data-loss rules">
          {data?.rules.length === 0 && <li className="p-3 text-sm text-fg-muted">No rules.</li>}
          {data?.rules.map((rule) => (
            <li key={rule.id} className="flex items-center justify-between gap-3 p-3 text-sm">
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-medium">{rule.name}<Badge>{rule.action === "block" ? "Blocks" : "Flags"}</Badge></div>
                <div className="truncate text-xs text-fg-muted">{rule.builtin ? data.builtins.find((b) => b.id === rule.builtin)?.label : <code>{rule.pattern}</code>}</div>
              </div>
              <div className="flex items-center gap-2">
                <Switch aria-label={`${rule.name} on`} checked={rule.enabled}
                  onCheckedChange={(enabled) => void adminService.updateDlpRule(rule.id, { enabled }).then(refresh, fail("Could not change the rule"))} />
                <Button variant="secondary" size="sm" onClick={() => void adminService.deleteDlpRule(rule.id).then(refresh, fail("Could not remove the rule"))}>Remove</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </SettingSection>
  );
}
