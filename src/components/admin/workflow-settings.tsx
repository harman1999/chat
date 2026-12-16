"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Workflow as WorkflowIcon, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection, SettingSelect } from "@/components/settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useActiveWorkspace, useUsers } from "@/hooks";
import { boardService, channelService, workflowService } from "@/services";
import type { Workflow, WorkflowAction, WorkflowBranch, WorkflowLogin, WorkflowCondition, WorkflowRun, WorkflowTrigger } from "@/services";
import { isApiError } from "@/services/http";

const EMPTY_ACTION: WorkflowAction = { type: "post_message", channelId: "", text: "" };
const MAX_CONDITIONS = 3;
const MAX_BRANCHES = 5;
const MINUTE_CHOICES = [5, 10, 15, 30];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const zones = (): string[] => (typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);

/** A choice of the columns on a channel's board. */
function ColumnSelect({ id, channelId, value, onChange }: { id: string; channelId: string; value: string; onChange: (columnId: string) => void }) {
  const { data } = useQuery({ queryKey: ["board", channelId], queryFn: () => boardService.get(channelId), enabled: Boolean(channelId) });
  return (
    <SettingSelect id={id} value={value} onChange={(event) => onChange(event.target.value)} disabled={!channelId}>
      <option value="">Choose a column…</option>
      {data?.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
    </SettingSelect>
  );
}

/**
 * Workflows: "when this happens in a channel, do this". Triggers: a word in a message, or a card moved to a
 * column. Actions: post a message, or add a card. Messages can use {{user}}, {{channel}}, {{text}}, {{card}}
 * and {{column}}. Actions are done as the person who made the workflow, so they can only reach channels
 * that person is in; what a workflow posts or adds never starts another workflow.
 */
/** A list of up to 5 steps (post a message, or add a card). `prefix` names them for screen readers ("Step 1 channel"). */
function StepsEditor({ label, prefix, steps, setSteps, min, channels }: { label: string; prefix: string; steps: WorkflowAction[]; setSteps: (next: (all: WorkflowAction[]) => WorkflowAction[]) => void; min: number; channels: { id: string; name: string }[] | undefined }) {
  const set = (index: number, next: WorkflowAction) => setSteps((all) => all.map((step, i) => (i === index ? next : step)));
  const setLogin = (index: number, action: Extract<WorkflowAction, { type: "call_url" }>, next: Partial<WorkflowLogin>) => set(index, { ...action, login: { ...action.login!, ...next } });
  return (
    <div className="grid max-w-2xl gap-3" role="group" aria-label={label}>
      {steps.map((action, index) => {
        const n = `${prefix} ${index + 1}`;
        return (
          <div key={index} className="grid gap-2 rounded-md border border-border p-3">
            <div className="flex items-center justify-between text-sm font-medium">
              {n[0].toUpperCase() + n.slice(1)}
              {steps.length > min && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${n.toLowerCase()}`} onClick={() => setSteps((all) => all.filter((_, i) => i !== index))}><X /></Button>}
            </div>
            <SettingSelect aria-label={`${n} does`} value={action.type}
              onChange={(event) => {
                const channelId = action.type === "call_url" ? "" : action.channelId;
                set(index, event.target.value === "post_message" ? { type: "post_message", channelId, text: "" } : event.target.value === "call_url" ? { type: "call_url", url: "", text: "" } : { type: "create_card", channelId, columnId: "", title: "" });
              }}>
              <option value="post_message">Post a message</option>
              <option value="create_card">Add a card to a board</option>
              <option value="call_url">Send to a web address outside (Slack, Discord, Teams…)</option>
            </SettingSelect>
            {action.type !== "call_url" && (
              <SettingSelect aria-label={`${n} channel`} value={action.channelId}
                onChange={(event) => set(index, action.type === "create_card" ? { ...action, channelId: event.target.value, columnId: "" } : { ...action, channelId: event.target.value })}>
                <option value="">In which channel…</option>
                {channels?.map((channel) => <option key={channel.id} value={channel.id}>#{channel.name}</option>)}
              </SettingSelect>
            )}
            {action.type === "call_url" ? (
              <>
                <Input aria-label={`${n} web address`} value={action.url} maxLength={600} autoComplete="off" spellCheck={false} placeholder="https://hooks.slack.com/services/…" onChange={(event) => set(index, { ...action, url: event.target.value })} />
                <Input aria-label={`${n} message`} value={action.text} maxLength={2000} placeholder="Text to send, e.g. {{user}} said: {{text}}" onChange={(event) => set(index, { ...action, text: event.target.value })} />
                {(action.headers ?? []).map((header, h) => (
                  <div key={h} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
                    <Input aria-label={`${n} header ${h + 1} name`} value={header.name} maxLength={40} autoComplete="off" spellCheck={false} placeholder="Authorization"
                      onChange={(event) => set(index, { ...action, headers: (action.headers ?? []).map((x, i) => (i === h ? { ...x, name: event.target.value } : x)) })} />
                    <Input aria-label={`${n} header ${h + 1} value`} type="password" value={header.value} maxLength={500} autoComplete="new-password" spellCheck={false} placeholder="Bearer …"
                      onChange={(event) => set(index, { ...action, headers: (action.headers ?? []).map((x, i) => (i === h ? { ...x, value: event.target.value } : x)) })} />
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${n.toLowerCase()} header ${h + 1}`} onClick={() => set(index, { ...action, headers: (action.headers ?? []).filter((_, i) => i !== h) })}><X /></Button>
                  </div>
                ))}
                {(action.headers ?? []).length < 3 && (
                  <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => set(index, { ...action, headers: [...(action.headers ?? []), { name: "", value: "" }] })}><Plus /> Add a login header</Button>
                )}
                {action.login ? (
                  <fieldset className="grid gap-2 rounded-md border border-dashed border-border p-3" aria-label={`${n} log in first`}>
                    <div className="flex items-center justify-between text-xs font-medium">
                      Log in first
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${n.toLowerCase()} login`} onClick={() => set(index, { ...action, login: undefined })}><X /></Button>
                    </div>
                    <Input aria-label={`${n} login address`} value={action.login.url} maxLength={600} autoComplete="off" spellCheck={false} placeholder="https://auth.example.com/oauth/token"
                      onChange={(event) => setLogin(index, action, { url: event.target.value })} />
                    <SettingSelect aria-label={`${n} login format`} value={action.login.format} onChange={(event) => {
                      const format = event.target.value as WorkflowLogin["format"];
                      // Basic wants two fields with fixed names: set them up (keeping what was typed when they are already there).
                      const has = (name: string) => action.login!.fields.some((x) => x.name === name);
                      setLogin(index, action, format === "basic" && !(has("username") && has("password") && action.login!.fields.length === 2) ? { format, fields: [{ name: "username", value: "" }, { name: "password", value: "" }] } : { format });
                    }}>
                      <option value="form">Send the fields as a form (most token addresses)</option>
                      <option value="json">Send the fields as JSON</option>
                      <option value="basic">Basic: send a username and password in the header</option>
                    </SettingSelect>
                    {action.login.fields.map((field, f) => (
                      <div key={f} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
                        <Input aria-label={`${n} login field ${f + 1} name`} value={field.name} maxLength={40} autoComplete="off" spellCheck={false} placeholder="client_id"
                          onChange={(event) => setLogin(index, action, { fields: action.login!.fields.map((x, i) => (i === f ? { ...x, name: event.target.value } : x)) })} />
                        <Input aria-label={`${n} login field ${f + 1} value`} type="password" value={field.value} maxLength={500} autoComplete="new-password" spellCheck={false} placeholder="value"
                          onChange={(event) => setLogin(index, action, { fields: action.login!.fields.map((x, i) => (i === f ? { ...x, value: event.target.value } : x)) })} />
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${n.toLowerCase()} login field ${f + 1}`} disabled={action.login!.fields.length === 1}
                          onClick={() => setLogin(index, action, { fields: action.login!.fields.filter((_, i) => i !== f) })}><X /></Button>
                      </div>
                    ))}
                    {action.login.fields.length < 5 && (
                      <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => setLogin(index, action, { fields: [...action.login!.fields, { name: "", value: "" }] })}><Plus /> Add a login field</Button>
                    )}
                    <div className="grid gap-2 sm:grid-cols-3">
                      <Input aria-label={`${n} token field`} value={action.login.tokenField} maxLength={100} autoComplete="off" spellCheck={false} placeholder="access_token" onChange={(event) => setLogin(index, action, { tokenField: event.target.value })} />
                      <Input aria-label={`${n} token header`} value={action.login.header} maxLength={40} autoComplete="off" spellCheck={false} placeholder="Authorization" onChange={(event) => setLogin(index, action, { header: event.target.value })} />
                      <Input aria-label={`${n} token prefix`} value={action.login.prefix} maxLength={20} autoComplete="off" spellCheck={false} placeholder="Bearer " onChange={(event) => setLogin(index, action, { prefix: event.target.value })} />
                    </div>
                    <p className="text-xs text-fg-muted">
                      Before each call, these fields are sent to the login address; the token is taken from its JSON answer (the first box: a name like access_token, or data.token) and sent with the
                      call as the header in the second box, after the prefix in the third. The values are kept encrypted and never shown again (leave them as shown to keep them; if you change the login
                      address to another site you must type them again). The login&apos;s answer is never shown or kept.
                    </p>
                  </fieldset>
                ) : (
                  <Button type="button" variant="secondary" size="sm" className="justify-self-start"
                    onClick={() => set(index, { ...action, login: { url: "", format: "form", fields: [{ name: "", value: "" }], tokenField: "access_token", header: "Authorization", prefix: "Bearer " } })}>
                    <Plus /> Log in to another service first
                  </Button>
                )}
                <p className="text-xs text-fg-muted">
                  For a service that wants a login, add a header such as Authorization with the value Bearer … . Its value is kept encrypted and never shown again (leave it as shown to keep it; if you change the address to another site you must type it again).
                </p>
                <p className="text-xs text-fg-muted">
                  Later steps can use what the service answers: {"{{reply}}"} for its text, or {"{{reply.name}}"} for a field of a JSON answer ({"{{reply.items.0.title}}"} picks from a list).
                </p>
                <p className="text-xs text-fg-muted">
                  Sent as JSON ({`{"text": …, "content": …}`}), which Slack, Discord and Teams accept. The address is the key to that service, so it is hidden once saved
                  (leave it as shown to keep it). Only public addresses work; what you send leaves this workspace. Calls are signed: you get a signing secret once, when you save.
                </p>
              </>
            ) : action.type === "post_message" ? (
              <Input aria-label={`${n} message`} value={action.text} maxLength={2000} placeholder="Message, e.g. {{user}} finished {{card}}" onChange={(event) => set(index, { ...action, text: event.target.value })} />
            ) : (
              <>
                <ColumnSelect id={`wf-${label}-${index}-column`} channelId={action.channelId} value={action.columnId} onChange={(columnId) => set(index, { ...action, columnId })} />
                <Input aria-label={`${n} card title`} value={action.title} maxLength={200} placeholder="Card title, e.g. Follow up on {{card}}" onChange={(event) => set(index, { ...action, title: event.target.value })} />
              </>
            )}
          </div>
        );
      })}
      {steps.length < 5 && <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => setSteps((all) => [...all, { ...EMPTY_ACTION }])}><Plus /> {min === 0 ? "Add an otherwise step" : "Add a step"}</Button>}
    </div>
  );
}

/** Up to 3 conditions (all must hold). `prefix` names them for screen readers ("Condition 1", "Otherwise if 1, condition 1"). */
function ConditionsEditor({ label, prefix, addLabel, kind, conditions, setConditions, people }: { label: string; prefix: string; addLabel: string; kind: WorkflowTrigger["type"]; conditions: WorkflowCondition[]; setConditions: (next: (all: WorkflowCondition[]) => WorkflowCondition[]) => void; people: { id: string; displayName: string }[] | undefined }) {
  const set = (index: number, next: WorkflowCondition) => setConditions((all) => all.map((condition, i) => (i === index ? next : condition)));
  return (
    <div className="grid max-w-2xl gap-3" role="group" aria-label={label}>
      {conditions.map((condition, index) => (
        <div key={index} className="grid gap-2 rounded-md border border-border p-3 sm:grid-cols-[12rem_1fr_auto] sm:items-center">
          <SettingSelect aria-label={`${prefix} ${index + 1}`} value={condition.type}
            onChange={(event) => {
              const type = event.target.value as WorkflowCondition["type"];
              set(index, type === "text_contains" || type === "text_excludes" ? { type, value: "" } : { type, userId: "" });
            }}>
            {kind !== "member_joined" && <option value="text_contains">The text contains</option>}
            {kind !== "member_joined" && <option value="text_excludes">The text does not contain</option>}
            {kind !== "webhook" && <option value="person_is">It was done by</option>}
            {kind !== "webhook" && <option value="person_is_not">It was not done by</option>}
          </SettingSelect>
          {condition.type === "text_contains" || condition.type === "text_excludes" ? (
            <Input aria-label={`${prefix} ${index + 1} text`} value={condition.value} maxLength={60} placeholder="A word or phrase" onChange={(event) => set(index, { ...condition, value: event.target.value })} />
          ) : (
            <SettingSelect aria-label={`${prefix} ${index + 1} person`} value={condition.userId} onChange={(event) => set(index, { ...condition, userId: event.target.value })}>
              <option value="">Choose a person…</option>
              {people?.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}
            </SettingSelect>
          )}
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${prefix.toLowerCase()} ${index + 1}`} onClick={() => setConditions((all) => all.filter((_, i) => i !== index))}><X /></Button>
        </div>
      ))}
      {conditions.length < MAX_CONDITIONS && (
        <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => setConditions((all) => [...all, kind === "member_joined" ? { type: "person_is_not", userId: "" } : { type: "text_contains", value: "" }])}>
          <Plus /> {addLabel}
        </Button>
      )}
    </div>
  );
}

export function WorkflowSettings() {
  const queryClient = useQueryClient();
  const workspace = useActiveWorkspace();
  const { data: workflows, isPending } = useQuery({ queryKey: ["admin-workflows"], queryFn: () => workflowService.list() });
  const { data: channels } = useQuery({
    queryKey: ["workflow-channels", workspace?.id],
    queryFn: async () => (await channelService.listChannels(workspace!.id)).filter((channel) => channel.kind === "public" || channel.kind === "private"),
    enabled: Boolean(workspace),
  });
  const [name, setName] = useState("");
  const [kind, setKind] = useState<WorkflowTrigger["type"]>("message_keyword");
  const [triggerChannel, setTriggerChannel] = useState("");
  const [keyword, setKeyword] = useState("");
  const [triggerColumn, setTriggerColumn] = useState("");
  // For a reaction trigger: the one emoji it waits for (empty: any reaction).
  const [triggerEmoji, setTriggerEmoji] = useState("");
  const [conditions, setConditions] = useState<WorkflowCondition[]>([]);
  // For a schedule: how often, at what time (for hourly, only the minutes count), on which day (weekly), in which time zone.
  const [every, setEvery] = useState<"minutes" | "hour" | "day" | "weekday" | "week">("day");
  const [everyMinutes, setEveryMinutes] = useState(15); // for "every N minutes"
  const [time, setTime] = useState("09:00");
  const [weekday, setWeekday] = useState(1);
  const [timeZone, setTimeZone] = useState(browserZone);
  const [elseActions, setElseActions] = useState<WorkflowAction[]>([]);
  const [branches, setBranches] = useState<WorkflowBranch[]>([]);
  // A webhook's address is shown once, when it is made (only its hash is kept).
  const [webhookUrl, setWebhookUrl] = useState<{ name: string; url: string } | null>(null);
  // Likewise a signing secret: what a receiver checks the signature of a call against.
  const [signing, setSigning] = useState<{ name: string; secret: string } | null>(null);
  const { data: people } = useUsers();
  const [actions, setActions] = useState<WorkflowAction[]>([{ ...EMPTY_ACTION }]);
  const [isBusy, setIsBusy] = useState(false);
  // The workflow being changed, or null when the form makes a new one.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [openRuns, setOpenRuns] = useState<string | null>(null);
  const { data: runs } = useQuery({ queryKey: ["admin-workflow-runs", openRuns], queryFn: () => workflowService.runs(openRuns as string), enabled: openRuns !== null });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-workflows"] });
  const fail = (title: string) => (error: unknown) => toast.error(title, { description: isApiError(error) ? error.message : undefined });
  const actionReady = (action: WorkflowAction) => (action.type === "call_url" ? Boolean(action.url.trim() && action.text.trim() && (action.headers ?? []).every((header) => header.name.trim() && header.value) && (!action.login || Boolean(action.login.url.trim() && action.login.tokenField.trim() && action.login.header.trim() && action.login.fields.every((field) => field.name.trim() && field.value)))) : Boolean(action.channelId) && (action.type === "post_message" ? action.text.trim() : action.columnId && action.title.trim()));
  const hasChannel = kind !== "schedule" && kind !== "webhook";
  const triggerReady = (hasChannel ? Boolean(triggerChannel) : true) && (kind === "message_keyword" ? Boolean(keyword.trim()) : kind === "card_moved" ? Boolean(triggerColumn) : kind === "schedule" ? (every === "minutes" || /^([01]\d|2[0-3]):[0-5]\d$/.test(time)) && Boolean(timeZone) : true);
  const conditionReady = (condition: WorkflowCondition) => (condition.type === "person_is" || condition.type === "person_is_not" ? Boolean(condition.userId) : Boolean(condition.value.trim()));
  const canAdd = Boolean(name.trim() && triggerReady && conditions.every(conditionReady) && actions.every((action) => actionReady(action)) && elseActions.every((action) => actionReady(action)) && branches.every((branch) => branch.conditions.length > 0 && branch.conditions.every(conditionReady) && branch.actions.length > 0 && branch.actions.every(actionReady)));

  const clearForm = () => {
    setEditingId(null);
    setName(""); setKind("message_keyword"); setTriggerChannel(""); setKeyword(""); setTriggerColumn(""); setTriggerEmoji(""); setConditions([]); setElseActions([]); setBranches([]); setEvery("day"); setEveryMinutes(15); setTime("09:00"); setWeekday(1); setTimeZone(browserZone()); setActions([{ ...EMPTY_ACTION }]);
  };

  /** Puts a saved workflow into the form, to be changed. */
  const startEditing = (workflow: Workflow) => {
    setEditingId(workflow.id);
    setName(workflow.name);
    setKind(workflow.trigger.type);
    setTriggerChannel("channelId" in workflow.trigger ? workflow.trigger.channelId : "");
    if (workflow.trigger.type === "schedule") { setEvery(workflow.trigger.every); setEveryMinutes(workflow.trigger.interval ?? 15); setTime(workflow.trigger.time); setWeekday(workflow.trigger.weekday ?? 1); setTimeZone(workflow.trigger.timeZone); }
    setElseActions((workflow.elseActions ?? []).map((action) => ({ ...action })));
    setBranches((workflow.branches ?? []).map((branch) => ({ conditions: branch.conditions.map((c) => ({ ...c })), actions: branch.actions.map((a) => ({ ...a })) })));
    setKeyword(workflow.trigger.type === "message_keyword" ? workflow.trigger.keyword : "");
    setTriggerColumn(workflow.trigger.type === "card_moved" ? workflow.trigger.columnId : "");
    setTriggerEmoji(workflow.trigger.type === "reaction_added" ? (workflow.trigger.emoji ?? "") : "");
    setConditions((workflow.conditions ?? []).map((condition) => ({ ...condition })));
    setActions(workflow.actions.map((action) => ({ ...action })));
    document.getElementById("wf-name")?.scrollIntoView({ block: "center" });
  };

  const add = async () => {
    setIsBusy(true);
    try {
      const trigger: WorkflowTrigger =
        kind === "message_keyword" ? { type: kind, channelId: triggerChannel, keyword: keyword.trim() }
        : kind === "card_moved" ? { type: kind, channelId: triggerChannel, columnId: triggerColumn }
        : kind === "member_joined" ? { type: kind, channelId: triggerChannel }
        : kind === "schedule" ? { type: kind, every, time, timeZone, ...(every === "week" ? { weekday } : {}), ...(every === "minutes" ? { interval: everyMinutes } : {}) }
        : kind === "webhook" ? { type: kind }
        : { type: kind, channelId: triggerChannel, ...(triggerEmoji.trim() ? { emoji: triggerEmoji.trim() } : {}) };
      const only = conditions.map((condition) => (condition.type === "text_contains" || condition.type === "text_excludes" ? { ...condition, value: condition.value.trim() } : condition));
      const tidy = (action: WorkflowAction): WorkflowAction => (action.type === "create_card" ? { ...action, title: action.title.trim() } : action.type === "call_url" ? { ...action, url: action.url.trim(), text: action.text.trim(), ...(action.headers?.length ? { headers: action.headers.map((header) => ({ ...header, name: header.name.trim() })) } : { headers: undefined }), login: action.login ? { ...action.login, url: action.login.url.trim(), tokenField: action.login.tokenField.trim(), header: action.login.header.trim(), fields: action.login.fields.map((field) => ({ ...field, name: field.name.trim() })) } : undefined } : { ...action, text: action.text.trim() });
      const steps = actions.map(tidy);
      const otherwise = conditions.length > 0 ? elseActions.map(tidy) : [];
      const chain = conditions.length > 0 ? branches.map((branch) => ({ conditions: branch.conditions.map((c) => (c.type === "text_contains" || c.type === "text_excludes" ? { ...c, value: c.value.trim() } : c)), actions: branch.actions.map(tidy) })) : [];
      const made = editingId
        ? await workflowService.update(editingId, { name: name.trim(), trigger, conditions: only, actions: steps, elseActions: otherwise, branches: chain })
        : await workflowService.create({ name: name.trim(), trigger, conditions: only, actions: steps, elseActions: otherwise, branches: chain });
      if (made?.webhookUrl) setWebhookUrl({ name: name.trim(), url: made.webhookUrl });
      if (made?.signingSecret) setSigning({ name: name.trim(), secret: made.signingSecret });
      toast.success(editingId ? "Workflow saved" : "Workflow created");
      clearForm();
      await refresh();
    } catch (error) {
      fail("Could not save the workflow")(error);
    } finally {
      setIsBusy(false);
    }
  };

  const channelName = (id: string) => (channels?.find((channel) => channel.id === id)?.name ? `#${channels.find((channel) => channel.id === id)?.name}` : "a channel");
  const describe = (workflow: Workflow) => {
    const trigger = workflow.trigger;
    const where = "channelId" in trigger ? channelName(trigger.channelId) : "";
    const when =
      trigger.type === "schedule" ? `${{ minutes: `every ${trigger.interval ?? 15} minutes`, hour: "every hour", day: "every day", weekday: "every weekday", week: `every ${WEEKDAYS[trigger.weekday ?? 0]}` }[trigger.every]} ${trigger.every === "minutes" ? `(${trigger.timeZone})` : `at ${trigger.every === "hour" ? `:${trigger.time.slice(3)} past` : trigger.time} (${trigger.timeZone})`}`
      : trigger.type === "webhook" ? `its web address is called${workflow.webhookPrefix ? ` (${workflow.webhookPrefix}…)` : ""}`
      : trigger.type === "message_keyword" ? `a message in ${where} says “${trigger.keyword}”`
      : trigger.type === "card_moved" ? `a card in ${where} moves to a chosen column`
      : trigger.type === "member_joined" ? `someone joins ${where}`
      : `someone reacts ${trigger.emoji ? `with ${trigger.emoji} ` : ""}to a message in ${where}`;
    const only = (workflow.conditions ?? []).map((condition) => {
      const who = (id: string) => people?.find((person) => person.id === id)?.displayName ?? "someone";
      return condition.type === "text_contains" ? `the text has “${condition.value}”` : condition.type === "text_excludes" ? `the text does not have “${condition.value}”` : condition.type === "person_is" ? `it is ${who(condition.userId)}` : `it is not ${who(condition.userId)}`;
    });
    return `When ${when}${only.length ? `, and only if ${only.join(" and ")}` : ""}${(workflow.branches ?? []).length ? ` (then ${workflow.branches.length} “otherwise if”${workflow.branches.length === 1 ? "" : "s"})` : ""}: ${workflow.actions.map((action) => (action.type === "call_url" ? `send to ${action.url.replace(/^https?:\/\//, "").replace(/\/\(hidden\)$/, "")}` : action.type === "post_message" ? `post in ${channelName(action.channelId)}` : `add a card in ${channelName(action.channelId)}`)).join(", then ")}.`;
  };

  return (
    <SettingSection title="Workflows" description="When something happens — in a channel, at a set time, or when something outside calls a web address — do something, or something else if an “only if” does not hold.">
      <SettingRow label="Name" htmlFor="wf-name" control={<Input id="wf-name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />} />
      <SettingRow label="When" htmlFor="wf-kind"
        control={
          <SettingSelect id="wf-kind" value={kind} onChange={(event) => {
            const next = event.target.value as WorkflowTrigger["type"];
            setKind(next);
            // Someone joining has no text, so conditions about text no longer apply.
            const keepPeople = (all: WorkflowCondition[]) => all.filter((condition) => condition.type === "person_is" || condition.type === "person_is_not");
            const keepText = (all: WorkflowCondition[]) => all.filter((condition) => condition.type === "text_contains" || condition.type === "text_excludes");
            if (next === "member_joined") { setConditions(keepPeople); setBranches((all) => all.map((branch) => ({ ...branch, conditions: keepPeople(branch.conditions) }))); }
            // Nothing happens in a channel for these: a schedule has nothing to check, a webhook has only text.
            if (next === "schedule") { setConditions([]); setElseActions([]); setBranches([]); }
            if (next === "webhook") { setConditions(keepText); setBranches((all) => all.map((branch) => ({ ...branch, conditions: keepText(branch.conditions) }))); }
          }}>
            <option value="message_keyword">A message contains a word</option>
            <option value="card_moved">A card is moved to a column</option>
            <option value="member_joined">Someone joins the channel</option>
            <option value="reaction_added">Someone reacts to a message</option>
            <option value="schedule">At a set time</option>
            <option value="webhook">Something outside calls a web address</option>
          </SettingSelect>
        } />
      {hasChannel && <SettingRow label="In channel" htmlFor="wf-trigger-channel"
        control={
          <SettingSelect id="wf-trigger-channel" value={triggerChannel} onChange={(event) => { setTriggerChannel(event.target.value); setTriggerColumn(""); }}>
            <option value="">Choose a channel…</option>
            {channels?.map((channel) => <option key={channel.id} value={channel.id}>#{channel.name}</option>)}
          </SettingSelect>
        } />}
      {kind === "schedule" && (
        <div className="grid max-w-2xl gap-3 sm:grid-cols-2">
          <SettingSelect aria-label="How often" value={every === "minutes" ? `minutes-${everyMinutes}` : every}
            onChange={(event) => {
              const value = event.target.value;
              if (value.startsWith("minutes-")) { setEvery("minutes"); setEveryMinutes(Number(value.slice(8))); } else setEvery(value as typeof every);
            }}>
            {MINUTE_CHOICES.map((n) => <option key={n} value={`minutes-${n}`}>Every {n} minutes</option>)}
            <option value="hour">Every hour</option>
            <option value="day">Every day</option>
            <option value="weekday">Every weekday (Monday to Friday)</option>
            <option value="week">Every week</option>
          </SettingSelect>
          {every === "week" && (
            <SettingSelect aria-label="On which day" value={weekday} onChange={(event) => setWeekday(Number(event.target.value))}>
              {WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
            </SettingSelect>
          )}
          {every !== "minutes" && <Input aria-label={every === "hour" ? "Minutes past the hour (HH:MM, only the minutes count)" : "At what time (HH:MM)"} value={time} maxLength={5} placeholder="09:30" onChange={(event) => setTime(event.target.value)} />}
          <Input aria-label="Time zone" list="wf-zones" value={timeZone} maxLength={64} onChange={(event) => setTimeZone(event.target.value)} />
          <datalist id="wf-zones">{zones().map((zone) => <option key={zone} value={zone} />)}</datalist>
          <p className="text-xs text-fg-muted sm:col-span-2">Runs as you, at that time by the clocks of that zone (daylight saving included); “every N minutes” keeps to the clock (:00, :15, …), and is not offered more often than every 5 minutes. If the server is not running at the time, a run more than an hour late is skipped. {"{{date}}"} is the day. A schedule has no “only if”.</p>
        </div>
      )}
      {kind === "webhook" && (
        <p className="max-w-2xl text-xs text-fg-muted">
          Gets its own secret web address, shown once when you save. A POST to it (optionally <code>{`{"text": "…"}`}</code>) runs the steps as you; {"{{text}}"} is that text and {"{{date}}"} the day.
          Anyone with the address can start it, so treat it like a password: a new address replaces the old one.
        </p>
      )}
      {kind === "message_keyword" && (
        <SettingRow label="Word or phrase" htmlFor="wf-keyword" description="Not case-sensitive; found anywhere in a message."
          control={<Input id="wf-keyword" value={keyword} maxLength={60} onChange={(event) => setKeyword(event.target.value)} />} />
      )}
      {kind === "card_moved" && (
        <SettingRow label="Column" htmlFor="wf-trigger-column" control={<ColumnSelect id="wf-trigger-column" channelId={triggerChannel} value={triggerColumn} onChange={setTriggerColumn} />} />
      )}
      {kind === "member_joined" && <p className="max-w-2xl text-xs text-fg-muted">Runs for everyone who becomes a member from now on, however they were added. {"{{user}}"} is the person who joined.</p>}
      {kind === "reaction_added" && (
        <SettingRow label="Emoji" htmlFor="wf-emoji" description="One emoji, or :custom_name:. Leave empty for any reaction. {{text}} is the message reacted to."
          control={<Input id="wf-emoji" value={triggerEmoji} maxLength={40} placeholder="🎉 or :party_parrot:" onChange={(event) => setTriggerEmoji(event.target.value)} />} />
      )}

      {kind !== "schedule" && <ConditionsEditor label="Only if" prefix="Condition" addLabel="Only if…" kind={kind} conditions={conditions} setConditions={setConditions} people={people} />}

      <StepsEditor label="Steps" prefix="Step" steps={actions} setSteps={setActions} min={1} channels={channels} />
      {conditions.length > 0 && branches.map((branch, index) => {
        const setBranch = (next: Partial<WorkflowBranch>) => setBranches((all) => all.map((b, i) => (i === index ? { ...b, ...next } : b)));
        return (
          <div key={index} className="grid max-w-2xl gap-3 rounded-md border border-dashed border-border p-3" role="group" aria-label={`Otherwise if ${index + 1}`}>
            <div className="flex items-center justify-between text-sm font-medium">
              Otherwise, if…
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove otherwise if ${index + 1}`} onClick={() => setBranches((all) => all.filter((_, i) => i !== index))}><X /></Button>
            </div>
            <ConditionsEditor label={`Otherwise if ${index + 1} conditions`} prefix={`Otherwise if ${index + 1}, condition`} addLabel="Add a condition" kind={kind} conditions={branch.conditions}
              setConditions={(next) => setBranch({ conditions: next(branch.conditions) })} people={people} />
            <StepsEditor label={`Otherwise if ${index + 1} steps`} prefix={`Otherwise if ${index + 1}, step`} steps={branch.actions} setSteps={(next) => setBranch({ actions: next(branch.actions) })} min={1} channels={channels} />
          </div>
        );
      })}
      {conditions.length > 0 && branches.length < MAX_BRANCHES && (
        <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => setBranches((all) => [...all, { conditions: [kind === "member_joined" ? { type: "person_is_not", userId: "" } : { type: "text_contains", value: "" }], actions: [{ ...EMPTY_ACTION }] }])}>
          <Plus /> Add an “otherwise if”
        </Button>
      )}
      {conditions.length > 0 && (
        <>
          <p className="max-w-2xl text-xs text-fg-muted">Otherwise: what to do when this happens and none of the above holds. Leave empty to do nothing then.</p>
          <StepsEditor label="Otherwise" prefix="Otherwise, step" steps={elseActions} setSteps={setElseActions} min={0} channels={channels} />
        </>
      )}
      {editingId && <p className="max-w-2xl text-xs text-fg-muted">Changing a workflow. Saving new steps makes you the person it runs as, so every channel it names must be one you are in.</p>}
      <div className="flex gap-2">
        <Button onClick={() => void add()} disabled={!canAdd || isBusy}>{isBusy ? <Loader2 className="animate-spin" /> : <WorkflowIcon />} {editingId ? "Update workflow" : "Save workflow"}</Button>
        {editingId && <Button type="button" variant="secondary" onClick={clearForm} disabled={isBusy}>Cancel</Button>}
      </div>

      {webhookUrl && (
        <div className="grid max-w-2xl gap-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm" role="status" aria-label="Webhook address">
          <div className="font-medium">Web address for “{webhookUrl.name}”: copy it now, it is not shown again.</div>
          <code className="break-all rounded bg-surface-sunken p-2 text-xs">{webhookUrl.url}</code>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => void navigator.clipboard.writeText(webhookUrl.url).then(() => toast.success("Copied"), () => toast.error("Could not copy: select it and copy by hand"))}>Copy</Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => setWebhookUrl(null)}>Done</Button>
          </div>
        </div>
      )}

      {signing && (
        <div className="grid max-w-2xl gap-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm" role="status" aria-label="Signing secret">
          <div className="font-medium">Signing secret for “{signing.name}”: copy it now, it is not shown again.</div>
          <code className="break-all rounded bg-surface-sunken p-2 text-xs">{signing.secret}</code>
          <p className="text-xs text-fg-muted">
            Every call it sends carries <code>X-Helix-Timestamp</code> and <code>X-Helix-Signature: v0=…</code>, the HMAC-SHA256 of <code>v0:&lt;timestamp&gt;:&lt;body&gt;</code> with this secret.
            Give it to whoever receives the calls, so they can check a call came from here (and reject old ones).
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => void navigator.clipboard.writeText(signing.secret).then(() => toast.success("Copied"), () => toast.error("Could not copy: select it and copy by hand"))}>Copy</Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => setSigning(null)}>Done</Button>
          </div>
        </div>
      )}

      {isPending ? <Skeleton className="h-16 max-w-2xl" /> : (
        <ul className="max-w-2xl divide-y divide-border rounded-md border border-border" aria-label="Workflows">
          {workflows?.length === 0 && <li className="p-3 text-sm text-fg-muted">No workflows.</li>}
          {workflows?.map((workflow) => (
            <li key={workflow.id} className="grid gap-2 p-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-medium">
                    {workflow.name}
                    {workflow.lastStatus && <Badge>{workflow.lastStatus === "ok" ? "Last run worked" : workflow.lastStatus === "failed" ? "Last run failed" : "Last run skipped"}</Badge>}
                  </div>
                  <div className="text-xs text-fg-muted">{describe(workflow)} Runs as {workflow.creatorName ?? "someone who has left"}.</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Switch aria-label={`${workflow.name} on`} checked={workflow.enabled} onCheckedChange={(enabled) => void workflowService.setEnabled(workflow.id, enabled).then(refresh, fail("Could not change the workflow"))} />
                  <Button variant="secondary" size="sm" onClick={() => startEditing(workflow)}>Edit</Button>
                  {[...workflow.actions, ...(workflow.elseActions ?? [])].some((action) => action.type === "call_url") && (
                    <Button variant="secondary" size="sm" onClick={() => void workflowService.renewSigningSecret(workflow.id).then((made) => { setSigning({ name: workflow.name, secret: made.signingSecret }); return refresh(); }, fail("Could not make a new signing secret"))}>New signing secret</Button>
                  )}
                  {workflow.trigger.type === "webhook" && (
                    <Button variant="secondary" size="sm" onClick={() => void workflowService.renewWebhook(workflow.id).then((made) => { setWebhookUrl({ name: workflow.name, url: made.webhookUrl }); return refresh(); }, fail("Could not make a new address"))}>New address</Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => setOpenRuns(openRuns === workflow.id ? null : workflow.id)}>History</Button>
                  <Button variant="secondary" size="sm" onClick={() => void workflowService.remove(workflow.id).then(() => { if (editingId === workflow.id) clearForm(); return refresh(); }, fail("Could not remove the workflow"))}>Remove</Button>
                </div>
              </div>
              {openRuns === workflow.id && (
                <ul className="rounded bg-surface-sunken p-2 text-xs" aria-label={`${workflow.name} history`}>
                  {runs?.length === 0 && <li>It has not run yet.</li>}
                  {runs?.map((run: WorkflowRun) => <li key={run.id}>{new Date(run.ranAt).toLocaleString()} · {run.status}{run.detail ? ` · ${run.detail}` : ""}</li>)}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </SettingSection>
  );
}
