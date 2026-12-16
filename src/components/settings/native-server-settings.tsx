"use client";

import { Button } from "@/components/ui/button";
import { useMounted } from "@/hooks";
import { nativeServer } from "@/lib/native-server";
import { SettingRow, SettingSection } from "./setting-primitives";

/**
 * Inside the phone app only: which server this is (a company can have its own), and — when the app holds several — a way
 * back to the list to switch or add one. Nothing in a browser.
 */
export function NativeServerSettings() {
  const mounted = useMounted();
  const info = mounted ? nativeServer() : null;
  if (!info) return null;

  return (
    <SettingSection title="This app" description="The server this app is connected to.">
      <SettingRow
        label="Connected to"
        description={info.canSwitch ? "Switch to another company's server, or add one." : "This app is built for this one server."}
        control={<span className="text-sm text-fg-muted" data-testid="native-server-origin">{info.origin}</span>}
      />
      {info.canSwitch && info.switchUrl && (
        <SettingRow
          label="Switch server"
          control={<Button variant="secondary" size="sm" onClick={() => window.location.assign(info.switchUrl as string)}>Switch server</Button>}
        />
      )}
    </SettingSection>
  );
}
