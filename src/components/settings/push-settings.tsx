"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2, Send, Smartphone, Trash2 } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  currentSubscription,
  isIos,
  isStandalone,
  notificationPermission,
  PushDenied,
  pushSupported,
  subscribeThisDevice,
  unsubscribeThisDevice,
} from "@/lib/push";
import { installAvailable, promptInstall, subscribeInstall } from "@/lib/pwa";
import { pushService } from "@/services";
import { isApiError, USE_MOCK_TRANSPORT } from "@/services/http";
import { SettingRow, SettingSection } from "./setting-primitives";

const noSubscription = () => () => {};
const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * Installing Helix as an app, and getting notifications on this phone or computer even when it is
 * closed. Lives at the top of Settings → Notifications.
 */
export function PushSettings() {
  const queryClient = useQueryClient();
  // False on the server and while hydrating, then the browser's real answer.
  const supported = useSyncExternalStore(noSubscription, pushSupported, () => false);
  const standalone = useSyncExternalStore(noSubscription, isStandalone, () => false);
  const ios = useSyncExternalStore(noSubscription, isIos, () => false);
  const canInstall = useSyncExternalStore(subscribeInstall, installAvailable, () => false);
  const permission = useSyncExternalStore(noSubscription, notificationPermission, () => "unsupported" as const);
  const [isBusy, setIsBusy] = useState(false);

  const here = useQuery({ queryKey: ["push-this-device"], queryFn: async () => Boolean(await currentSubscription()), enabled: supported });
  const devices = useQuery({ queryKey: ["push-devices"], queryFn: () => pushService.devices(), enabled: !USE_MOCK_TRANSPORT });
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: ["push-this-device"] }), queryClient.invalidateQueries({ queryKey: ["push-devices"] })]);

  const run = async (work: () => Promise<void>, fallback: string) => {
    setIsBusy(true);
    try {
      await work();
    } catch (error) {
      if (error instanceof PushDenied) toast.error("Notifications were not allowed", { description: "Allow them for this site in your browser's settings, then try again." });
      else toast.error(fallback, { description: isApiError(error) || error instanceof Error ? error.message : undefined });
    } finally {
      setIsBusy(false);
      await refresh();
    }
  };

  const turnOn = () =>
    run(async () => {
      const subscription = await subscribeThisDevice(await pushService.publicKey());
      await pushService.add(subscription);
      toast.success("Notifications are on for this device");
    }, "Could not turn notifications on");

  const turnOff = () =>
    run(async () => {
      const endpoint = await unsubscribeThisDevice();
      if (endpoint) await pushService.removeEndpoint(endpoint);
      toast.success("Notifications are off for this device");
    }, "Could not turn notifications off");

  const test = () =>
    run(async () => {
      const { sent } = await pushService.test();
      if (sent === 0) toast.info("Nothing was sent", { description: "No device has notifications on yet." });
      else toast.success("Test sent", { description: "It can take a few seconds. With Helix open and visible, no banner is shown." });
    }, "Could not send a test");

  const install = () =>
    run(async () => {
      if ((await promptInstall()) === "accepted") toast.success("Helix is installing");
    }, "Could not install");

  return (
    <SettingSection title="On your phone and computer" description="Install Helix as an app, and get notified even when it is closed.">
      {!standalone && (
        <SettingRow
          label="Install the app"
          description={
            canInstall
              ? "Adds Helix to your home screen or desktop, opening full-screen like any other app."
              : ios
                ? "On iPhone and iPad: tap the Share button in Safari, then “Add to Home Screen”. Open Helix from there to turn notifications on."
                : "In your browser's menu, choose “Install app” or “Add to Home screen”."
          }
          control={
            canInstall ? (
              <Button variant="secondary" size="sm" disabled={isBusy} onClick={() => void install()}>
                <Download />
                Install
              </Button>
            ) : (
              <Smartphone className="size-4 text-fg-subtle" aria-hidden />
            )
          }
        />
      )}

      <SettingRow
        label="Notifications on this device"
        htmlFor="push-here"
        description={
          USE_MOCK_TRANSPORT
            ? "Needs the real server."
            : !supported
              ? ios && !standalone
                ? "On iPhone, add Helix to your Home Screen first (above), then open it from there."
                : "This browser can't receive notifications. Try a current Chrome, Edge, Firefox or Safari."
              : permission === "denied"
                ? "Notifications are blocked for this site. Allow them in your browser's site settings, then come back."
                : "A banner when someone mentions you or sends you a direct message — following your quiet hours and levels below."
        }
        control={
          supported && !USE_MOCK_TRANSPORT ? (
            here.isPending ? (
              <Loader2 className="size-4 animate-spin text-fg-subtle" aria-hidden />
            ) : (
              <Switch
                id="push-here"
                checked={Boolean(here.data) && permission === "granted"}
                disabled={isBusy || permission === "denied"}
                onCheckedChange={(checked) => void (checked ? turnOn() : turnOff())}
              />
            )
          ) : undefined
        }
      />

      {(devices.data?.length ?? 0) > 0 && (
        <SettingRow
          label="Your devices"
          description="Where you get notifications. Signing out on a device turns them off there."
          control={
            <Button variant="secondary" size="sm" disabled={isBusy} onClick={() => void test()}>
              <Send />
              Send a test
            </Button>
          }
        >
          <ul className="mt-3 max-w-lg divide-y divide-border rounded-md border border-border">
            {devices.data!.map((device) => (
              <li key={device.id} className="flex items-center gap-3 px-3 py-2.5">
                <Smartphone className="size-4 shrink-0 text-fg-subtle" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-fg">{device.label || "A device"}</p>
                  <p className="text-2xs text-fg-subtle">Added {when(device.createdAt)}</p>
                </div>
                <Button
                  variant="danger-ghost"
                  size="icon-sm"
                  aria-label={`Turn off notifications on ${device.label || "this device"}`}
                  disabled={isBusy}
                  onClick={() => void run(async () => { await pushService.remove(device.id); }, "Could not remove it")}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        </SettingRow>
      )}
    </SettingSection>
  );
}
