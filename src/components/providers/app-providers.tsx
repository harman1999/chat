"use client";

import { useTheme } from "next-themes";
import { useEffect } from "react";
import { Toaster } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PreferencesEffects } from "./preferences-effects";
import { PwaRegistration } from "./pwa-registration";
import { QueryProvider } from "./query-provider";
import { ThemeProvider } from "./theme-provider";

/** Toasts inherit the resolved theme and the app's own surface tokens. */
function ThemedToaster() {
  const { resolvedTheme } = useTheme();

  return (
    <Toaster
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      position="bottom-right"
      offset={16}
      gap={8}
      toastOptions={{
        classNames: {
          toast:
            "!bg-surface-raised !border !border-border !text-fg !shadow-lg !rounded-lg !text-sm !font-sans",
          description: "!text-fg-muted !text-xs",
          actionButton: "!bg-accent !text-accent-fg !rounded-md !text-xs !h-7",
          cancelButton: "!bg-surface-hover !text-fg-muted !rounded-md !text-xs !h-7",
          error: "!text-danger",
          success: "!text-success",
        },
      }}
    />
  );
}

export function AppProviders({ children, nonce }: { children: React.ReactNode; nonce?: string }) {
  // Dialogs lock page scrolling by adding a <style> element, which the Content-Security-Policy only
  // allows with this request's nonce. The library that does it looks for the nonce in this global.
  useEffect(() => {
    if (nonce) (window as unknown as { __webpack_nonce__?: string }).__webpack_nonce__ = nonce;
  }, [nonce]);
  return (
    // The theme library writes one inline script to avoid a flash of the wrong theme.
    <ThemeProvider nonce={nonce} attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryProvider>
        <TooltipProvider delayDuration={350} skipDelayDuration={250}>
          <PreferencesEffects />
          <PwaRegistration />
          {children}
          <ThemedToaster />
        </TooltipProvider>
      </QueryProvider>
    </ThemeProvider>
  );
}
