"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { SettingRow, SettingSection } from "@/components/settings";
import { Input } from "@/components/ui/input";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Compliance export: every message in a date range as one file (a message to a line, oldest first),
 * direct messages and deleted ones included. The download is a plain link, so the browser streams it
 * to disk; it needs the settings permission and is recorded in the audit trail.
 */
export function ComplianceExport() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const href = `/api/v1/admin/compliance-export${params.size ? `?${params}` : ""}`;

  return (
    <SettingSection title="Compliance export" description="Download messages as a file for an auditor or a legal request. Every export is recorded in the audit log.">
      <SettingRow label="From" htmlFor="export-from" description="Optional. Leave both empty for everything."
        control={<Input id="export-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />} />
      <SettingRow label="Up to (not including)" htmlFor="export-to"
        control={<Input id="export-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />} />
      <a href={href} download className={cn(buttonVariants({ variant: "secondary" }), "w-fit")}>
        <Download /> Download export
      </a>
    </SettingSection>
  );
}
