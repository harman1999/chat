/** Mirrors `TRANSLATE_LANGUAGES` in server/lib/translate.ts — kept short on purpose, not DeepL's full list. */
export const TRANSLATE_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "nl", label: "Dutch" },
  { code: "pl", label: "Polish" },
  { code: "ru", label: "Russian" },
  { code: "ja", label: "Japanese" },
  { code: "zh", label: "Chinese" },
  { code: "ko", label: "Korean" },
  { code: "ar", label: "Arabic" },
  { code: "hi", label: "Hindi" },
  { code: "tr", label: "Turkish" },
] as const;

export function languageName(code: string): string {
  return TRANSLATE_LANGUAGES.find((lang) => lang.code === code)?.label ?? code.toUpperCase();
}
