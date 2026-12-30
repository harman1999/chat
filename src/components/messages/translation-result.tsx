"use client";

import { X } from "lucide-react";
import { languageName } from "@/lib/translate-languages";

/** The translated text under a message, with a way back to the original. Nothing here is ever sent anywhere else. */
export function TranslationResult({
  text,
  sourceLang,
  onDismiss,
}: {
  text: string;
  sourceLang: string;
  onDismiss: () => void;
}) {
  return (
    <div className="mt-1 flex items-start gap-2 rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-sm text-fg">
      <div className="min-w-0 flex-1">
        <p className="whitespace-pre-wrap break-words">{text}</p>
        <p className="mt-0.5 text-2xs text-fg-subtle">Translated from {languageName(sourceLang)}</p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Show original"
        className="grid size-5 shrink-0 place-items-center rounded text-fg-subtle hover:bg-surface-hover hover:text-fg"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
