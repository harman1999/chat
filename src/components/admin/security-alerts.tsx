"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LockOpen, ShieldAlert, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { adminService } from "@/services";
import { isApiError } from "@/services/http";

/**
 * A banner across the top of Administration when sign-in attacks look real: accounts
 * locked out right now, or a password that someone knows (they passed it and failed the
 * second step). Shown only to people allowed to act on it; says nothing when all is quiet.
 */
export function SecurityAlerts() {
  const queryClient = useQueryClient();
  const [dismissed, setDismissed] = useState(false);
  const { data } = useQuery({
    queryKey: ["admin-security-alerts"],
    queryFn: () => adminService.securityAlerts(),
    // A person without the permission gets a 403 once; no point asking again.
    retry: false,
    refetchInterval: 60_000,
  });

  if (!data || dismissed) return null;
  const { lockedNow, lockedNowTotal, last24h } = data;
  if (lockedNowTotal === 0 && last24h.twoFactorLockouts === 0) return null;

  const unlock = async (id: string, name: string) => {
    try {
      await adminService.unlockUser(id);
      await queryClient.invalidateQueries({ queryKey: ["admin-security-alerts"] });
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      toast.success("Account unlocked", { description: name });
    } catch (error) {
      toast.error("Could not unlock the account", { description: isApiError(error) ? error.message : undefined });
    }
  };

  return (
    <section role="alert" aria-label="Security alerts" className="mb-5 rounded-lg border border-danger/40 bg-danger-subtle p-3.5 text-sm">
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          {last24h.twoFactorLockouts > 0 && (
            <p className="text-fg">
              <span className="font-semibold">Someone knows {last24h.accountsTwoFactor === 1 ? "a password" : `${last24h.accountsTwoFactor} passwords`}.</span>{" "}
              In the last 24 hours, {last24h.twoFactorLockouts} sign-in{last24h.twoFactorLockouts === 1 ? "" : "s"} entered the right
              password and then failed the second step. Two-factor kept them out; the people affected should change their password.
            </p>
          )}
          {lockedNowTotal > 0 && (
            <div>
              <p className="text-fg">
                <span className="font-semibold">
                  {lockedNowTotal} account{lockedNowTotal === 1 ? " is" : "s are"} locked out right now
                </span>{" "}
                after repeated failed sign-ins{last24h.passwordLockouts > 0 ? ` (${last24h.passwordLockouts} lockout${last24h.passwordLockouts === 1 ? "" : "s"} in 24 hours)` : ""}.
              </p>
              <ul className="mt-1.5 flex flex-wrap gap-2">
                {lockedNow.map((person) => (
                  <li key={person.id} className="flex items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1 text-xs text-fg">
                    <span className="max-w-[16rem] truncate">{person.displayName}</span>
                    <Button variant="ghost" size="xs" onClick={() => void unlock(person.id, person.displayName)}>
                      <LockOpen />
                      Unlock
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-fg-muted">
            <Link href="/admin/audit-log" className="font-medium text-accent hover:underline">
              Open the audit log
            </Link>{" "}
            ·{" "}
            <Link href="/admin/authentication" className="font-medium text-accent hover:underline">
              Require two-factor
            </Link>
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Dismiss until the next refresh" onClick={() => setDismissed(true)}>
          <X />
        </Button>
      </div>
    </section>
  );
}
