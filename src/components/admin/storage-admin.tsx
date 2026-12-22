"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Box } from "@/components/ui/inline-style";
import { HardDrive } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { SettingRow, SettingSection } from "@/components/settings";
import { isApiError } from "@/services/http";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { adminService } from "@/services";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AdminPage } from "./admin-page";
import { StatTile } from "./stat-tile";

/**
 * Storage breakdown.
 *
 * A stacked bar rather than a pie: five categories with one dominant slice are
 * far easier to compare along a shared baseline, and it doubles as the quota
 * gauge.
 */
function StorageBar({
  buckets,
  quotaBytes,
}: {
  buckets: { key: string; label: string; bytes: number; fileCount: number }[];
  quotaBytes: number;
}) {
  const used = buckets.reduce((sum, bucket) => sum + bucket.bytes, 0);
  // Categorical slots, not a ramp: these categories have no natural order, and
  // shading by size would re-encode the length the bar already shows.
  const tones = ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4", "bg-chart-5"];

  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-fg">
          {formatBytes(used)}{" "}
          <span className="font-normal text-fg-muted">of {formatBytes(quotaBytes)} used</span>
        </p>
        <p className="text-2xs tabular-nums text-fg-subtle">
          {Math.round((used / quotaBytes) * 100)}%
        </p>
      </div>

      <div
        className="mt-2 flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full bg-surface-active"
        role="img"
        aria-label={`Storage used: ${buckets
          .map((bucket) => `${bucket.label} ${formatBytes(bucket.bytes)}`)
          .join(", ")}`}
      >
        {buckets.map((bucket, index) => (
          <Box
            as="span"
            key={bucket.key}
            className={cn("first:rounded-l-full", tones[index % tones.length])}
            css={{ width: `calc(${(bucket.bytes / quotaBytes) * 100}% - 2px)` }}
          />
        ))}
      </div>

      <ul className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {buckets.map((bucket, index) => (
          <li key={bucket.key} className="flex items-center gap-2 text-xs">
            <span className={`size-2.5 shrink-0 rounded-sm ${tones[index % tones.length]}`} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-fg">{bucket.label}</span>
            <span className="shrink-0 tabular-nums text-fg-muted">{formatBytes(bucket.bytes)}</span>
            <span className="w-20 shrink-0 text-right tabular-nums text-fg-subtle">
              {bucket.fileCount.toLocaleString()} files
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The most the server reads into memory for one upload; the settings schema and the upload code use the same figure. */
const MAX_UPLOAD_MB = 50;

export function StorageAdmin() {
  const storageQuery = useQuery({ queryKey: ["admin-storage"], queryFn: () => adminService.storage() });
  const statsQuery = useQuery({ queryKey: ["admin-stats"], queryFn: () => adminService.stats() });

  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: ["admin-settings"], queryFn: () => adminService.settings() });
  const scanningQuery = useQuery({ queryKey: ["admin-storage-scanning"], queryFn: () => adminService.storageScanning() });
  const [isSaving, setIsSaving] = useState(false);

  const setBlockExecutables = async (block: boolean) => {
    setIsSaving(true);
    try {
      await adminService.updateSettings({ blockExecutableUploads: block });
      await queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
      toast.success(block ? "Programs and scripts are blocked" : "Programs and scripts are allowed", {
        description: block ? "New uploads of .exe, .sh and similar files are refused." : "People can upload .exe, .sh and similar files again.",
      });
    } catch (error) {
      toast.error("Could not change the rule", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsSaving(false);
    }
  };

  // What is typed, until it is saved. null = show what the server has.
  const [draftMb, setDraftMb] = useState<string | null>(null);
  const savedMb = settingsQuery.data?.maxUploadMb;

  const saveMaxUpload = async () => {
    if (draftMb === null) return;
    const mb = Number(draftMb);
    if (!Number.isInteger(mb) || mb < 1 || mb > MAX_UPLOAD_MB) {
      toast.error("Use a whole number from 1 to " + MAX_UPLOAD_MB, {
        description: `The server reads uploads into memory, so ${MAX_UPLOAD_MB} MB is the most it takes.`,
      });
      setDraftMb(null);
      return;
    }
    if (mb === savedMb) {
      setDraftMb(null);
      return;
    }
    setIsSaving(true);
    try {
      await adminService.updateSettings({ maxUploadMb: mb });
      await queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
      toast.success(`Maximum file size is now ${mb} MB`, { description: "Applies to new uploads. Files already stored are not affected." });
    } catch (error) {
      toast.error("Could not save the file size", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setDraftMb(null);
      setIsSaving(false);
    }
  };

  const used = storageQuery.data?.reduce((sum, bucket) => sum + bucket.bytes, 0) ?? 0;
  const files = storageQuery.data?.reduce((sum, bucket) => sum + bucket.fileCount, 0) ?? 0;
  const quota = statsQuery.data?.storageQuotaBytes ?? 0;

  return (
    <AdminPage
      title="File storage"
      description="What the workspace is storing, and the rules applied to new uploads."
    >
      <div className="space-y-8">
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile
            label="Used"
            value={formatBytes(used)}
            hint={quota ? `of ${formatBytes(quota)} quota` : undefined}
            icon={HardDrive}
            isPending={storageQuery.isPending}
          />
          <StatTile
            label="Files"
            value={files.toLocaleString()}
            hint="across all channels"
            isPending={storageQuery.isPending}
          />
          <StatTile
            label="Largest category"
            value={storageQuery.data?.[0]?.label ?? "—"}
            hint={storageQuery.data?.[0] ? formatBytes(storageQuery.data[0].bytes) : undefined}
            isPending={storageQuery.isPending}
          />
        </div>

        <SettingSection title="Usage by type" description="Totals across every channel and direct message.">
          <div className="p-4">
            {storageQuery.isPending || statsQuery.isPending ? (
              <div className="space-y-3" aria-hidden>
                <Skeleton className="h-4 w-48 rounded-full" />
                <Skeleton className="h-2.5 w-full rounded-full" />
                <Skeleton className="h-16 w-full rounded-md" />
              </div>
            ) : (
              <StorageBar buckets={storageQuery.data ?? []} quotaBytes={quota} />
            )}
          </div>
        </SettingSection>

        <SettingSection title="Upload rules" description="Applied to every new file. What is shown here is what the server really does.">
          <SettingRow
            label="Maximum file size"
            description={`A larger upload is refused as it arrives. Between 1 and ${MAX_UPLOAD_MB} MB; ${MAX_UPLOAD_MB} MB is the most the server takes. Press Enter or click away to save.`}
            htmlFor="storage-max-upload"
            control={
              settingsQuery.isPending ? (
                <Skeleton className="h-8 w-24 rounded-md" />
              ) : (
                <div className="flex items-center gap-2">
                  <Input
                    id="storage-max-upload"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={MAX_UPLOAD_MB}
                    step={1}
                    className="w-20 tabular-nums"
                    value={draftMb ?? String(savedMb ?? MAX_UPLOAD_MB)}
                    disabled={isSaving}
                    onChange={(event) => setDraftMb(event.target.value)}
                    onBlur={() => void saveMaxUpload()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />
                  <span className="text-sm text-fg-muted">MB</span>
                </div>
              )
            }
          />
          <SettingRow
            label="File retention"
            description={
              <>
                Set under{" "}
                <Link href="/admin/system" className="text-accent underline-offset-2 hover:underline">
                  System → Data retention
                </Link>
                : files attached to deleted old messages go with them.
              </>
            }
          />
          <SettingRow
            label="Block programs and scripts"
            description="Refuses .exe, .msi, .bat, .sh, .jar, .apk and similar files — by name, and by what the file really is, so renaming one does not get it through."
            htmlFor="storage-exec"
            control={
              settingsQuery.isPending ? (
                <Skeleton className="h-5 w-8 rounded-full" />
              ) : (
                <Switch
                  id="storage-exec"
                  checked={settingsQuery.data?.blockExecutableUploads ?? true}
                  disabled={isSaving}
                  onCheckedChange={(checked) => void setBlockExecutables(checked)}
                />
              )
            }
          />
          <SettingRow
            label="Malware scanning"
            description={
              scanningQuery.data?.enabled
                ? `Every upload is checked by ${scanningQuery.data.engine} before it is stored; an infected file is refused and the attempt is logged.${
                    scanningQuery.data.onError === "closed" ? " If the scanner is down, uploads are refused until it is back." : " If the scanner is down, files are stored unscanned (a warning is logged)."
                  }`
                : "Not set up, so uploads are not scanned. It is switched on by the person running the server (CLAMAV_HOST; see the README, “Scanning uploads for malware”)."
            }
            control={
              scanningQuery.isPending ? (
                <Skeleton className="h-5 w-12 rounded-full" />
              ) : (
                <span className={scanningQuery.data?.enabled ? "text-sm font-medium text-success" : "text-sm font-medium text-fg-muted"}>
                  {scanningQuery.data?.enabled ? "On" : "Off"}
                </span>
              )
            }
          />
        </SettingSection>
      </div>
    </AdminPage>
  );
}
