"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, Fingerprint, Loader2, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { RecoveryCodes } from "@/components/auth/two-factor-parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { usePasskeysSupported } from "@/hooks/usePasskeysSupported";
import { createPasskey, PasskeyCancelled } from "@/lib/passkeys";
import { userService, type PasskeySummary } from "@/services";
import { isApiError } from "@/services/http";
import { SettingRow } from "./setting-primitives";

type Panel =
  | { kind: "none" }
  | { kind: "add" }
  | { kind: "codes"; codes: string[] }
  | { kind: "remove"; passkey: PasskeySummary };

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const message = (caught: unknown, fallback: string) => (isApiError(caught) || caught instanceof Error ? caught.message : fallback);

/**
 * Passkeys: sign in with a fingerprint, face, PIN or security key instead of typing a
 * password — and a passkey also counts as the second step after one. Lives in Settings →
 * Profile → Sign-in, under the authenticator app.
 */
export function PasskeySection() {
  const queryClient = useQueryClient();
  const supported = usePasskeysSupported();
  const { data: passkeys, isPending } = useQuery({ queryKey: ["passkeys"], queryFn: () => userService.passkeys() });
  const [panel, setPanel] = useState<Panel>({ kind: "none" });
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["passkeys"] });
    await queryClient.invalidateQueries({ queryKey: ["two-factor"] });
  };
  const close = () => {
    setPanel({ kind: "none" });
    setPassword("");
    setName("");
    setError(null);
  };

  const run = async (work: () => Promise<void>, fallback: string) => {
    setIsBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      if (caught instanceof PasskeyCancelled) return; // closed the prompt: nothing to report
      setError(message(caught, fallback));
    } finally {
      setIsBusy(false);
    }
  };

  const add = () =>
    run(async () => {
      const label = name.trim() || `Passkey ${(passkeys?.length ?? 0) + 1}`;
      const options = await userService.passkeyCreationOptions(password);
      // The browser now shows its own prompt (fingerprint, face, PIN or security key).
      const made = await createPasskey(options);
      const saved = await userService.addPasskey(label, made);
      await refresh();
      toast.success("Passkey added", { description: label });
      if (saved.recoveryCodes) setPanel({ kind: "codes", codes: saved.recoveryCodes });
      else close();
      setPassword("");
      setName("");
    }, "Could not add the passkey. Try again.");

  const remove = (passkey: PasskeySummary) =>
    run(async () => {
      await userService.removePasskey(passkey.id, password);
      await refresh();
      toast.success("Passkey removed", { description: passkey.name });
      close();
    }, "Could not remove the passkey. Try again.");

  const rename = () =>
    run(async () => {
      if (!editing || !editing.draft.trim()) return;
      await userService.renamePasskey(editing.id, editing.draft.trim());
      await refresh();
      setEditing(null);
    }, "Could not rename it. Try again.");

  return (
    <SettingRow
      label="Passkeys"
      description="Sign in with your fingerprint, face, PIN or a security key instead of typing a password. A passkey can't be phished, and it also counts as the second step when you do use your password."
      control={
        isPending ? (
          <Skeleton className="h-8 w-28 rounded-md" />
        ) : panel.kind === "none" ? (
          <Button variant="secondary" size="sm" disabled={!supported} onClick={() => setPanel({ kind: "add" })}>
            <Fingerprint />
            Add a passkey
          </Button>
        ) : undefined
      }
    >
      {!supported && !isPending && (
        <p className="mt-3 text-xs text-fg-subtle">This browser cannot create passkeys. Use a recent Chrome, Safari, Edge or Firefox.</p>
      )}

      {(passkeys?.length ?? 0) > 0 && (
        <ul className="mt-3 max-w-lg divide-y divide-border rounded-md border border-border">
          {passkeys!.map((passkey) => (
            <li key={passkey.id} className="flex items-center gap-3 px-3 py-2.5">
              <Fingerprint className="size-4 shrink-0 text-fg-subtle" aria-hidden />
              <div className="min-w-0 flex-1">
                {editing?.id === passkey.id ? (
                  <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void rename();
                    }}
                  >
                    <Input
                      aria-label="Passkey name"
                      value={editing.draft}
                      maxLength={60}
                      autoFocus
                      onChange={(event) => setEditing({ id: passkey.id, draft: event.target.value })}
                    />
                    <Button type="submit" size="sm" variant="primary" disabled={isBusy || !editing.draft.trim()}>
                      Save
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </form>
                ) : (
                  <>
                    <p className="flex items-center gap-1.5 truncate text-sm font-medium text-fg">
                      {passkey.name}
                      {passkey.synced && (
                        <Badge variant="neutral" size="sm" title="Syncs between your devices through your password manager or account">
                          <Cloud className="size-3" aria-hidden /> Synced
                        </Badge>
                      )}
                    </p>
                    <p className="text-2xs text-fg-subtle">
                      Added {when(passkey.createdAt)} · {passkey.lastUsedAt ? `last used ${when(passkey.lastUsedAt)}` : "never used"}
                    </p>
                  </>
                )}
              </div>
              {editing?.id !== passkey.id && (
                <div className="flex shrink-0 gap-1">
                  <Button variant="ghost" size="icon-sm" aria-label={`Rename ${passkey.name}`} onClick={() => setEditing({ id: passkey.id, draft: passkey.name })}>
                    <Pencil />
                  </Button>
                  <Button variant="danger-ghost" size="icon-sm" aria-label={`Remove ${passkey.name}`} onClick={() => setPanel({ kind: "remove", passkey })}>
                    <Trash2 />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {panel.kind === "add" && (
        <form
          className="mt-3 max-w-md space-y-3 rounded-md border border-border bg-surface-subtle p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="passkey-name" className="text-xs">
              Name (so you can tell your devices apart)
            </Label>
            <Input id="passkey-name" value={name} maxLength={60} placeholder="e.g. Work laptop, Phone" autoFocus onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="passkey-password" className="text-xs">
              Current password
            </Label>
            <Input
              id="passkey-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setError(null);
              }}
            />
            <p className="text-2xs text-fg-subtle">To confirm it is you. Your device will then ask for a fingerprint, face or PIN.</p>
          </div>
          {error && <FormError message={error} />}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={!password || isBusy}>
              {isBusy && <Loader2 className="animate-spin" />}
              Continue
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={isBusy} onClick={close}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {panel.kind === "codes" && (
        <div className="mt-3 max-w-md rounded-md border border-border bg-surface-subtle p-3">
          <RecoveryCodes codes={panel.codes} onDone={close} />
        </div>
      )}

      {panel.kind === "remove" && (
        <form
          className="mt-3 max-w-md space-y-3 rounded-md border border-border bg-surface-subtle p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void remove(panel.passkey);
          }}
        >
          <p className="text-xs text-fg-muted">
            Remove <span className="font-medium text-fg">{panel.passkey.name}</span>? That device can no longer sign in with it. Confirm with your password.
          </p>
          <Input
            type="password"
            aria-label="Current password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setError(null);
            }}
          />
          {error && <FormError message={error} />}
          <div className="flex gap-2">
            <Button type="submit" variant="danger" size="sm" disabled={!password || isBusy}>
              {isBusy && <Loader2 className="animate-spin" />}
              Remove passkey
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={isBusy} onClick={close}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && panel.kind === "none" && <div className="mt-3 max-w-md"><FormError message={error} /></div>}
    </SettingRow>
  );
}

function FormError({ message: text }: { message: string }) {
  return (
    <p role="alert" className="rounded-md bg-danger-subtle px-2.5 py-2 text-xs text-danger">
      {text}
    </p>
  );
}
