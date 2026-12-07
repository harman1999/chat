"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection, SettingSelect } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { adminService } from "@/services";
import { isApiError } from "@/services/http";
import type { ScimMapping } from "@/types";

const FIELDS: { key: keyof ScimMapping & string; label: string; description: string; options: Record<string, string> }[] = [
  { key: "email", label: "Email address", description: "Which attribute is the sign-in address.", options: { userName: "userName", emails: "The primary entry of emails" } },
  { key: "displayName", label: "Display name", description: "The short name shown beside messages.", options: { displayName: "displayName", formatted: "name.formatted", givenName: "name.givenName (first name)", ignore: "Don't use the provider's" } },
  { key: "fullName", label: "Full name", description: "Used in search and profiles.", options: { name: "name.formatted, or givenName + familyName", displayName: "displayName", ignore: "Don't use the provider's" } },
  { key: "title", label: "Job title", description: "Leave it to people if your provider's titles are not reliable.", options: { title: "title", ignore: "Don't use the provider's" } },
  { key: "department", label: "Department", description: "From the enterprise extension.", options: { department: "enterprise department", ignore: "Don't use the provider's" } },
];

const SAMPLE = JSON.stringify(
  { userName: "ada@example.com", displayName: "Ada L.", name: { givenName: "Ada", familyName: "Lovelace", formatted: "Ada Lovelace" }, emails: [{ value: "ada.lovelace@example.com", primary: true }], title: "Engineer", "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User": { department: "R&D" } },
  null, 2,
);

/**
 * Which attribute of the provider's user fills each field. The defaults follow the standard; change one
 * when your provider puts the same thing somewhere else, or choose "don't use" to leave a field to
 * people themselves. It applies from the provider's next request — nobody is changed retroactively.
 */
export function ScimMappingSettings() {
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({ queryKey: ["admin-scim-mapping"], queryFn: () => adminService.scimMapping() });
  const [draft, setDraft] = useState<ScimMapping | null>(null);
  const [sample, setSample] = useState(SAMPLE);
  const [result, setResult] = useState<Awaited<ReturnType<typeof adminService.previewScimMapping>> | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const mapping = draft ?? data?.mapping;
  const dirty = Boolean(draft && data && JSON.stringify(draft) !== JSON.stringify(data.mapping));
  const fail = (title: string) => (error: unknown) => toast.error(title, { description: isApiError(error) ? error.message : undefined });

  const save = async () => {
    if (!draft) return;
    setIsBusy(true);
    try {
      await adminService.saveScimMapping(draft);
      await queryClient.invalidateQueries({ queryKey: ["admin-scim-mapping"] });
      setDraft(null);
      toast.success("Mapping saved", { description: "It applies from the provider's next request." });
    } catch (error) {
      fail("Could not save the mapping")(error);
    } finally {
      setIsBusy(false);
    }
  };

  const tryIt = async () => {
    let user: unknown;
    try {
      user = JSON.parse(sample);
    } catch {
      toast.error("That is not valid JSON");
      return;
    }
    try {
      setResult(await adminService.previewScimMapping(user, mapping));
    } catch (error) {
      setResult(null);
      fail("Could not read that sample")(error);
    }
  };

  return (
    <SettingSection title="Attribute mapping" description="Where in your provider's user each field comes from.">
      {isPending || !mapping ? (
        <Skeleton className="mx-4 h-24 sm:mx-5" />
      ) : (
        FIELDS.map((field) => (
          <SettingRow key={field.key} label={field.label} description={field.description} htmlFor={`scim-map-${field.key}`}
            control={
              <SettingSelect id={`scim-map-${field.key}`} value={mapping[field.key]} onChange={(e) => setDraft({ ...mapping, [field.key]: e.target.value } as ScimMapping)}>
                {Object.entries(field.options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </SettingSelect>
            } />
        ))
      )}
      <div className="flex items-center gap-2 px-4 py-2.5 sm:px-5">
        <Button size="sm" disabled={!dirty || isBusy} onClick={() => void save()}>{isBusy && <Loader2 className="animate-spin" />}Save mapping</Button>
        {dirty && <Button size="sm" variant="secondary" onClick={() => setDraft(null)}>Discard</Button>}
      </div>

      <div className="space-y-2 px-4 py-3.5 sm:px-5">
        <label htmlFor="scim-sample" className="text-xs font-medium text-fg">Try it: a user as your provider sends it</label>
        <textarea id="scim-sample" value={sample} onChange={(e) => setSample(e.target.value)} rows={8} spellCheck={false}
          className="w-full max-w-2xl rounded-md border border-border bg-surface-subtle p-2 font-mono text-xs text-fg" />
        <div><Button size="sm" variant="secondary" onClick={() => void tryIt()}>Show the result</Button></div>
        {result && (
          <dl aria-label="Result of the sample" className="grid max-w-2xl grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-xs">
            {([["Email", result.email ?? "—"], ["Full name", result.fullName || "—"], ["Display name", result.displayName || "—"], ["Job title", result.title || "—"], ["Department", result.department || "—"]] as const).map(([k, v]) => (
              <div key={k} className="contents"><dt className="text-fg-subtle">{k}</dt><dd className="text-fg">{v}</dd></div>
            ))}
          </dl>
        )}
      </div>
    </SettingSection>
  );
}
