"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { CUSTOM_EMOJI_KEY, useCurrentUserId, useCustomEmoji } from "@/hooks";
import { usePermission } from "@/hooks/usePermissions";
import { emojiService } from "@/services";
import { isApiError } from "@/services/http";

const NAME = /^[a-z0-9_]{2,32}$/;

/** Add a custom emoji (a small PNG, JPEG or WebP, up to 256 KB) and remove the ones you may. */
export function CustomEmojiDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const { list } = useCustomEmoji();
  const currentUserId = useCurrentUserId();
  const isAdmin = usePermission("p_admin_settings");
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const cleanName = name.trim().toLowerCase();
  const nameProblem = cleanName && !NAME.test(cleanName) ? "Use 2 to 32 lowercase letters, digits or underscores." : null;
  const tooBig = file ? file.size > 256 * 1024 : false;
  const canAdd = NAME.test(cleanName) && file !== null && !tooBig && !isBusy;

  const add = async () => {
    if (!file || !canAdd) return;
    setIsBusy(true);
    try {
      await emojiService.add(cleanName, file);
      await queryClient.invalidateQueries({ queryKey: CUSTOM_EMOJI_KEY });
      toast.success(`:${cleanName}: added`);
      setName("");
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
    } catch (error) {
      toast.error("Could not add it", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsBusy(false);
    }
  };

  const remove = async (id: string, emojiName: string) => {
    try {
      await emojiService.remove(id);
      await queryClient.invalidateQueries({ queryKey: CUSTOM_EMOJI_KEY });
      toast.success(`:${emojiName}: removed`);
    } catch (error) {
      toast.error("Could not remove it", { description: isApiError(error) ? error.message : undefined });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Custom emoji</DialogTitle>
          <DialogDescription>Type :name: in a message, or react with it. Everyone in the workspace can use what you add.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-5 py-4">
          <div className="flex gap-2">
            <Input aria-label="Emoji name" value={name} maxLength={32} placeholder="name, e.g. party_parrot" onChange={(event) => setName(event.target.value)} className="h-8 flex-1" />
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="Emoji image"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              className="h-8 w-44 text-xs text-fg-muted file:mr-2 file:rounded-md file:border file:border-border file:bg-surface-subtle file:px-2 file:py-1 file:text-xs"
            />
          </div>
          {(nameProblem || tooBig) && <p className="text-xs text-danger">{nameProblem ?? "The image must be 256 KB or smaller."}</p>}
          <div className="flex items-center justify-between">
            <p className="text-2xs text-fg-subtle">PNG, JPEG or WebP, up to 256 KB. Square images look best.</p>
            <Button size="sm" variant="primary" disabled={!canAdd} onClick={() => void add()}>
              {isBusy && <Loader2 className="animate-spin" />}
              Add emoji
            </Button>
          </div>
        </div>
        <div className="max-h-[40vh] divide-y divide-border overflow-y-auto border-t border-border">
          {list.length === 0 && <p className="px-5 py-5 text-center text-sm text-fg-subtle">No custom emoji yet.</p>}
          {list.map((emoji) => (
            <div key={emoji.id} className="flex items-center gap-3 px-5 py-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- a small same-origin image from our own API */}
              <img src={emoji.url} alt="" className="size-6 object-contain" />
              <code className="min-w-0 flex-1 truncate text-xs text-fg">:{emoji.name}:</code>
              {(emoji.createdBy === currentUserId || isAdmin) && (
                <Button variant="ghost" size="icon-sm" aria-label={`Remove :${emoji.name}:`} onClick={() => void remove(emoji.id, emoji.name)}>
                  <Trash2 />
                </Button>
              )}
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
