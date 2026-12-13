"use client";

import { useQuery } from "@tanstack/react-query";
import { Ban, CalendarClock, Check, Fingerprint, KeyRound, Lock as LockIcon, LockOpen, MoreHorizontal, ShieldCheck, ShieldOff, UserPlus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { UserAvatar } from "@/components/common";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { useCurrentUserId } from "@/hooks";
import { adminService } from "@/services";
import { isApiError } from "@/services/http";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AccountStatus, AdminUser } from "@/types";
import { AccessEndDialog } from "./access-end-dialog";
import { ChannelLimitDialog } from "./channel-limit-dialog";
import { AddMemberDialog } from "./add-member-dialog";
import { AdminPage } from "./admin-page";
import { DataTable, type Column } from "./data-table";
import { TemporaryPasswordDialog, type TemporaryPassword } from "./temporary-password-dialog";

const STATUS_VARIANT: Record<AccountStatus, "success" | "warning" | "neutral"> = {
  active: "success",
  invited: "warning",
  deactivated: "neutral",
};

const STATUS_FILTERS: { value: AccountStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "invited", label: "Invited" },
  { value: "deactivated", label: "Deactivated" },
];

export function UsersAdmin() {
  const [statusFilter, setStatusFilter] = useState<AccountStatus | "all">("all");
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null);
  const [accessFor, setAccessFor] = useState<AdminUser | null>(null);
  const [limitFor, setLimitFor] = useState<AdminUser | null>(null);
  const [revealed, setRevealed] = useState<TemporaryPassword | null>(null);
  const currentUserId = useCurrentUserId();

  const setStatus = async (row: AdminUser, status: "active" | "deactivated") => {
    await adminService.setUserStatus(row.id, status);
    await usersQuery.refetch();
  };

  const reactivate = async (row: AdminUser) => {
    try {
      await setStatus(row, "active");
      toast.success("Account reactivated", { description: `${row.displayName} can sign in again.` });
    } catch (error) {
      toast.error("Could not reactivate the account", {
        description: isApiError(error) ? error.message : undefined,
      });
    }
  };

  const askToDeactivate = (row: AdminUser) =>
    setConfirm({
      title: `Deactivate ${row.displayName}?`,
      destructive: true,
      confirmLabel: "Yes, deactivate",
      cancelLabel: "No",
      description: (
        <>
          They are signed out everywhere at once and cannot sign in until you reactivate them. Their
          messages stay. To let them back in later, use <strong>Reactivate account</strong> in the same
          menu.
        </>
      ),
      onConfirm: async () => {
        try {
          await setStatus(row, "deactivated");
          toast.success("Account deactivated", { description: row.displayName });
        } catch (error) {
          toast.error("Could not deactivate the account", {
            description: isApiError(error) ? error.message : undefined,
          });
          throw error;
        }
      },
    });

  const askToResetPassword = (row: AdminUser) =>
    setConfirm({
      title: `Reset ${row.displayName}'s password?`,
      destructive: true,
      confirmLabel: "Yes, reset it",
      cancelLabel: "No",
      description: (
        <>
          Their current password stops working and they are signed out everywhere. You will get a
          temporary password to give them — it is shown once.
        </>
      ),
      onConfirm: async () => {
        try {
          const result = await adminService.resetPassword(row.id);
          setRevealed({ displayName: row.displayName, username: result.username, password: result.password });
        } catch (error) {
          toast.error("Could not reset the password", {
            description: isApiError(error) ? error.message : undefined,
          });
          throw error;
        }
      },
    });

  const unlock = async (row: AdminUser) => {
    try {
      await adminService.unlockUser(row.id);
      await usersQuery.refetch();
      toast.success("Account unlocked", {
        description: `${row.displayName} can try again. If they did not make the failed attempts, they should still change their password.`,
      });
    } catch (error) {
      toast.error("Could not unlock the account", { description: isApiError(error) ? error.message : undefined });
    }
  };

  const setEmailVerified = async (row: AdminUser, verified: boolean) => {
    try {
      await adminService.setEmailVerified(row.id, verified);
      await usersQuery.refetch();
      toast.success(verified ? "Address confirmed" : "Address marked unconfirmed", {
        description: verified ? `Single sign-on and the directory may now link ${row.displayName}'s sign-in.` : `${row.displayName} will not be linked to a provider until it is confirmed.`,
      });
    } catch (error) {
      toast.error("Could not change the address check", { description: isApiError(error) ? error.message : undefined });
    }
  };

  const askToSetPasskeyOnly = (row: AdminUser) =>
    setConfirm({
      title: row.passkeyOnly ? `Let ${row.displayName} sign in with a password again?` : `Make ${row.displayName}'s account passkey only?`,
      destructive: !row.passkeyOnly,
      confirmLabel: row.passkeyOnly ? "Yes, allow it" : "Yes, passkey only",
      cancelLabel: "No",
      description: row.passkeyOnly ? (
        <>Their password works at sign-in again. If they lost their passkeys, reset their password too.</>
      ) : (
        <>
          Their password stops working at sign-in, so a leaked password gets nobody in. They need a passkey
          already (they can add one in Settings), and they are signed out everywhere now. If they lose every
          passkey, switch this off and reset their password.
        </>
      ),
      onConfirm: async () => {
        try {
          await adminService.setPasskeyOnly(row.id, !row.passkeyOnly);
          await usersQuery.refetch();
          toast.success(row.passkeyOnly ? "Password allowed again" : "Passkey only", { description: row.displayName });
        } catch (error) {
          toast.error("Could not change sign-in", { description: isApiError(error) ? error.message : undefined });
          throw error;
        }
      },
    });

  const askToResetTwoFactor = (row: AdminUser) =>
    setConfirm({
      title: `Turn off ${row.displayName}'s two-factor sign-in?`,
      destructive: true,
      confirmLabel: "Yes, turn it off",
      cancelLabel: "No",
      description: (
        <>
          For someone who has lost their phone and their recovery codes. They are signed out everywhere and can
          sign in with their password again — and set two-factor up afresh, if your workspace requires it.
          Only do this once you are sure it is really them asking.
        </>
      ),
      onConfirm: async () => {
        try {
          await adminService.resetTwoFactor(row.id);
          await usersQuery.refetch();
          toast.success("Two-factor turned off", { description: row.displayName });
        } catch (error) {
          toast.error("Could not turn off two-factor", {
            description: isApiError(error) ? error.message : undefined,
          });
          throw error;
        }
      },
    });

  const usersQuery = useQuery({ queryKey: ["admin-users"], queryFn: () => adminService.listUsers() });
  const rolesQuery = useQuery({ queryKey: ["admin-roles"], queryFn: () => adminService.listRoles() });

  const guestRoleIds = useMemo(() => new Set((rolesQuery.data ?? []).filter((role) => role.kind === "guest").map((role) => role.id)), [rolesQuery.data]);
  const isGuestRow = (row: AdminUser) => guestRoleIds.has(row.roleId);

  const roleName = useMemo(() => {
    const map = new Map(rolesQuery.data?.map((role) => [role.id, role.name]));
    return (id: string) => map.get(id) ?? "Member";
  }, [rolesQuery.data]);

  const rows = useMemo(
    () =>
      (usersQuery.data ?? []).filter(
        (user) => statusFilter === "all" || user.status === statusFilter,
      ),
    [statusFilter, usersQuery.data],
  );

  const columns: Column<AdminUser>[] = [
    {
      id: "user",
      header: "Person",
      sortValue: (row) => row.displayName,
      searchValue: (row) => `${row.displayName} ${row.email} ${row.username}`,
      cell: (row) => (
        <div className="flex items-center gap-2.5">
          <UserAvatar user={row} size="md" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-fg">{row.displayName}</p>
            <p className="truncate text-2xs text-fg-subtle">{row.email}</p>
          </div>
        </div>
      ),
    },
    {
      id: "role",
      header: "Role",
      sortValue: (row) => roleName(row.roleId),
      searchValue: (row) => roleName(row.roleId),
      cell: (row) => <span className="text-xs text-fg-muted">{roleName(row.roleId)}</span>,
    },
    {
      id: "status",
      header: "Status",
      sortValue: (row) => row.status,
      cell: (row) => (
        <span className="inline-flex items-center gap-1.5">
          <Badge variant={STATUS_VARIANT[row.status]} size="sm" className="capitalize">
            {row.status}
          </Badge>
          {row.passkeyOnly && (
            <Badge size="sm" title="Signs in with a passkey only; the password is refused">
              Passkey only
            </Badge>
          )}
          {row.emailUnverified && (
            <Badge variant="warning" size="sm" title="The address was typed or changed by the person and has not been confirmed. Single sign-on and the directory will not link to this account.">
              Address unconfirmed
            </Badge>
          )}
          {row.channelLimit && (
            <Badge variant="accent-subtle" size="sm" title="Kept to a list of channels: nobody can add this guest to another one">
              Limited to {row.channelLimit.length} channel{row.channelLimit.length === 1 ? "" : "s"}
            </Badge>
          )}
          {row.channelCap !== null && (
            <Badge variant="accent-subtle" size="sm" title="Kept to a number of channels: nobody can add this guest to another one once they are in that many">
              At most {row.channelCap} channel{row.channelCap === 1 ? "" : "s"}
            </Badge>
          )}
          {row.accessExpiresAt && (
            <Badge variant="warning" size="sm" title="This account is switched off by itself at this time">
              Access ends {new Date(row.accessExpiresAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
            </Badge>
          )}
          {row.locked && (
            <Badge variant="danger" size="sm" title="Locked after too many failed sign-ins">
              Locked
            </Badge>
          )}
        </span>
      ),
    },
    {
      id: "twoFactor",
      header: "Two-factor",
      sortValue: (row) => (row.twoFactorEnabled ? 1 : 0),
      cell: (row) =>
        row.twoFactorEnabled ? (
          <Badge variant="success" size="sm">On</Badge>
        ) : (
          <span className="text-2xs text-fg-subtle">Off</span>
        ),
    },
    {
      id: "messages",
      header: "Messages",
      align: "right",
      sortValue: (row) => row.messageCount,
      cell: (row) => (
        <span className="text-xs tabular-nums text-fg-muted">
          {row.messageCount.toLocaleString()}
        </span>
      ),
    },
    {
      id: "lastSignIn",
      header: "Last sign-in",
      sortValue: (row) => (row.lastSignInAt ? Date.parse(row.lastSignInAt) : 0),
      cell: (row) => (
        <span className="text-2xs text-fg-muted">
          {row.lastSignInAt ? formatRelative(row.lastSignInAt) : "Never"}
        </span>
      ),
    },
    {
      id: "actions",
      header: "",
      align: "right",
      headerClassName: "w-10",
      cell: (row) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${row.displayName}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ShieldCheck />
                Change role
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-48">
                {(rolesQuery.data ?? []).map((role) => (
                  <DropdownMenuItem
                    key={role.id}
                    disabled={role.id === row.roleId}
                    onSelect={async () => {
                      try {
                        await adminService.setUserRole(row.id, role.id);
                        await usersQuery.refetch();
                        toast.success("Role updated", {
                          description: `${row.displayName} → ${role.name}`,
                        });
                      } catch {
                        toast.error("Could not change role", {
                          description: "You may not have permission.",
                        });
                      }
                    }}
                  >
                    {role.id === row.roleId && <Check />}
                    {role.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem disabled={row.id === currentUserId} onSelect={() => askToResetPassword(row)}>
              <KeyRound />
              Reset password
            </DropdownMenuItem>
            {row.locked && (
              <DropdownMenuItem onSelect={() => void unlock(row)}>
                <LockOpen />
                Unlock account
              </DropdownMenuItem>
            )}
            {row.emailUnverified && (
              <DropdownMenuItem disabled={row.id === currentUserId} onSelect={() => void setEmailVerified(row, true)}>
                <ShieldCheck />
                Confirm email address
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={row.id === currentUserId || row.roleId === "owner" || row.role === "owner"} onSelect={() => setAccessFor(row)}>
              <CalendarClock />
              {row.accessExpiresAt ? "Change access end date…" : "Set an access end date…"}
            </DropdownMenuItem>
            {isGuestRow(row) && (
              <DropdownMenuItem disabled={row.id === currentUserId} onSelect={() => setLimitFor(row)}>
                <LockIcon />
                {row.channelLimit || row.channelCap !== null ? "Change channel limits…" : "Limit channels…"}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => askToSetPasskeyOnly(row)}>
              <Fingerprint />
              {row.passkeyOnly ? "Allow password again" : "Passkey only"}
            </DropdownMenuItem>
            {row.twoFactorEnabled && (
              <DropdownMenuItem disabled={row.id === currentUserId} onSelect={() => askToResetTwoFactor(row)}>
                <ShieldOff />
                Reset two-factor
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {row.status === "deactivated" ? (
              <DropdownMenuItem onSelect={() => void reactivate(row)}>
                <Check />
                Reactivate account
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                variant="danger"
                disabled={row.id === currentUserId}
                onSelect={() => askToDeactivate(row)}
              >
                <Ban />
                Deactivate account
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];

  return (
    <AdminPage
      title="Users"
      description={`${(usersQuery.data?.length ?? 0).toLocaleString()} accounts in this workspace.`}
      actions={
        <Button variant="primary" size="sm" onClick={() => setIsAddOpen(true)}>
          <UserPlus />
          Add member
        </Button>
      }
    >
      <AddMemberDialog open={isAddOpen} onOpenChange={setIsAddOpen} />
      <ConfirmDialog options={confirm} onClose={() => setConfirm(null)} />
      <AccessEndDialog person={accessFor} onClose={() => setAccessFor(null)} />
      <ChannelLimitDialog person={limitFor} onClose={() => setLimitFor(null)} />
      <TemporaryPasswordDialog revealed={revealed} onClose={() => setRevealed(null)} />

      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(row) => row.id}
        isPending={usersQuery.isPending}
        searchPlaceholder="Search by name, email or username"
        emptyTitle="No accounts match this filter"
        toolbar={
          <div className="flex items-center gap-1">
            {STATUS_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                aria-pressed={statusFilter === filter.value}
                onClick={() => setStatusFilter(filter.value)}
                className={cn(
                  "rounded-md px-2 py-1 text-xs font-medium transition-colors",
                  statusFilter === filter.value
                    ? "bg-accent-subtle text-accent-subtle-fg"
                    : "text-fg-muted hover:bg-surface-hover hover:text-fg",
                )}
              >
                {filter.label}
              </button>
            ))}
          </div>
        }
      />
    </AdminPage>
  );
}
