"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { adminService } from "@/services";
import { isApiError } from "@/services/http";
import type { AdminUser } from "@/types";

/** A local date-and-time as the browser's own `datetime-local` text. */
const localInput = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/**
 * When someone's access ends by itself (a guest, a contractor). The gateway switches the account off at that
 * time and ends its sessions; this changes the date, or removes it so the access is open-ended again.
 * Opened for one person at a time; the form is remounted for each (see `key`), so it never shows the last one's date.
 */
export function AccessEndDialog({ person, onClose }: { person: AdminUser | null; onClose: () => void }) {
  return (
    <Dialog open={person !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        {person && <AccessEndForm key={person.id} person={person} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function AccessEndForm({ person, onClose }: { person: AdminUser; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState(person.accessExpiresAt ? localInput(new Date(person.accessExpiresAt)) : "");
  const [isSaving, setIsSaving] = useState(false);
  const [min] = useState(() => localInput(new Date(Date.now() + 60_000)));

  const save = async (expiresAt: Date | null) => {
    setIsSaving(true);
    try {
      await adminService.setAccessEnd(person.id, expiresAt ? expiresAt.toISOString() : null);
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      toast.success(expiresAt ? "Access end date saved" : "Access is open-ended again", {
        description: expiresAt
          ? `${person.displayName} will be switched off ${expiresAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`
          : undefined,
      });
      onClose();
    } catch (error) {
      toast.error("Could not change it", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Access for {person.displayName}</DialogTitle>
        <DialogDescription>
          At this time the account is deactivated and every session ends. Their messages stay. You can reinstate it later.
        </DialogDescription>
      </DialogHeader>
      <form
        noValidate // a time that has passed is explained by the server, not silently blocked by the browser
        className="space-y-3 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          const at = new Date(value);
          if (!value || Number.isNaN(at.getTime())) return;
          void save(at);
        }}
      >
        <label htmlFor="access-end" className="text-xs font-medium text-fg">
          Access ends
        </label>
        <input
          id="access-end"
          type="datetime-local"
          value={value}
          min={min}
          onChange={(event) => setValue(event.target.value)}
          className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm text-fg"
        />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" size="sm" className="flex-1" disabled={!value || isSaving}>
            Save
          </Button>
          {person.accessExpiresAt && (
            <Button type="button" variant="ghost" size="sm" disabled={isSaving} onClick={() => void save(null)}>
              Remove the end date
            </Button>
          )}
        </div>
      </form>
    </>
  );
}
