"use client";

import { useEffect } from "react";
import { startPwa } from "@/lib/pwa";

/** Registers the service worker and starts listening for the install offer. Renders nothing. */
export function PwaRegistration() {
  useEffect(() => {
    startPwa();
  }, []);
  return null;
}
