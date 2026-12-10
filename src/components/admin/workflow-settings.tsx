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
import type { Workflow, WorkflowAction, WorkflowCondition, WorkflowRun, WorkflowTrigger } from "@/services";
import { isApiError } from "@/services/http";

const EMPTY_ACTION: WorkflowAction = { type: "post_message", channelId: "", text: "" };
const MAX_CONDITIONS = 3;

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
  const { data: people } = useUsers();
  const [actions, setActions] = useState<WorkflowAction[]>([{ ...EMPTY_ACTION }]);
  const [isBusy, setIsBusy] = useState(false);
  // The workflow being changed, or null when the form makes a new one.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [openRuns, setOpenRuns] = useState<string | null>(null);
  const { data: runs } = useQuery({ queryKey: ["admin-workflow-runs", openRuns], queryFn: () => workflowService.runs(openRuns as string), enabled: openRuns !== null });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-workflows"] });
  const fail = (title: string) => (error: unknown) => toast.error(title, { description: isApiError(error) ? error.message : undefined });
  const actionReady = (action: WorkflowAction) => Boolean(action.channelId) && (action.type === "post_message" ? action.text.trim() : action.columnId && action.title.trim());
  const triggerReady = kind === "message_keyword" ? Boolean(keyword.trim()) : kind === "card_moved" ? Boolean(triggerColumn) : true;
  const conditionReady = (condition: WorkflowCondition) => (condition.type === "person_is" || condition.type === "person_is_not" ? Boolean(condition.userId) : Boolean(condition.value.trim()));
  const canAdd = Boolean(name.trim() && triggerChannel && triggerReady && conditions.every(conditionReady) && actions.every((action) => actionReady(action)));
  const setCondition = (index: number, next: WorkflowCondition) => setConditions((all) => all.map((condition, i) => (i === index ? next : condition)));
  const setAction = (index: number, next: WorkflowAction) => setActions((all) => all.map((action, i) => (i === index ? next : action)));

  const clearForm = () => {
    setEditingId(null);
    setName(""); setKind("message_keyword"); setTriggerChannel(""); setKeyword(""); setTriggerColumn(""); setTriggerEmoji(""); setConditions([]); setActions([{ ...EMPTY_ACTION }]);
  };

  /** Puts a saved workflow into the form, to be changed. */
  const startEditing = (workflow: Workflow) => {
    setEditingId(workflow.id);
    setName(workflow.name);
    setKind(workflow.trigger.type);
    setTriggerChannel(workflow.trigger.channelId);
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
        : { type: kind, channelId: triggerChannel, ...(triggerEmoji.trim() ? { emoji: triggerEmoji.trim() } : {}) };
      const only = conditions.map((condition) => (condition.type === "text_contains" || condition.type === "text_excludes" ? { ...condition, value: condition.value.trim() } : condition));
      const steps = actions.map((action) => (action.type === "post_message" ? { ...action, text: action.text.trim() } : { ...action, title: action.title.trim() }));
      if (editingId) await workflowService.update(editingId, { name: name.trim(), trigger, conditions: only, actions: steps });
      else await workflowService.create({ name: name.trim(), trigger, conditions: only, actions: steps });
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
    const where = channelName(trigger.channelId);
    const when =
      trigger.type === "message_keyword" ? `a message in ${where} says “${trigger.keyword}”`
      : trigger.type === "card_moved" ? `a card in ${where} moves to a chosen column`
      : trigger.type === "member_joined" ? `someone joins ${where}`
      : `someone reacts ${trigger.emoji ? `with ${trigger.emoji} ` : ""}to a message in ${where}`;
    const only = (workflow.conditions ?? []).map((condition) => {
      const who = (id: string) => people?.find((person) => person.id === id)?.displayName ?? "someone";
      return condition.type === "text_contains" ? `the text has “${condition.value}”` : condition.type === "text_excludes" ? `the text does not have “${condition.value}”` : condition.type === "person_is" ? `it is ${who(condition.userId)}` : `it is not ${who(condition.userId)}`;
    });
    return `When ${when}${only.length ? `, and only if ${only.join(" and ")}` : ""}: ${workflow.actions.map((action) => (action.type === "post_message" ? `post in ${channelName(action.channelId)}` : `add a card in ${channelName(action.channelId)}`)).join(", then ")}.`;
  };

  return (
    <SettingSection title="Workflows" description="When something happens in a channel, do something: answer a word, or react to a card being moved.">
      <SettingRow label="Name" htmlFor="wf-name" control={<Input id="wf-name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />} />
      <SettingRow label="When" htmlFor="wf-kind"
        control={
          <SettingSelect id="wf-kind" value={kind} onChange={(event) => {
            const next = event.target.value as WorkflowTrigger["type"];
            setKind(next);
            // Someone joining has no text, so conditions about text no longer apply.
            if (next === "member_joined") setConditions((all) => all.filter((condition) => condition.type === "person_is" || condition.type === "person_is_not"));
          }}>
            <option value="message_keyword">A message contains a word</option>
            <option value="card_moved">A card is moved to a column</option>
            <option value="member_joined">Someone joins the channel</option>
            <option value="reaction_added">Someone reacts to a message</option>
          </SettingSelect>
        } />
      <SettingRow label="In channel" htmlFor="wf-trigger-channel"
        control={
          <SettingSelect id="wf-trigger-channel" value={triggerChannel} onChange={(event) => { setTriggerChannel(event.target.value); setTriggerColumn(""); }}>
            <option value="">Choose a channel…</option>
            {channels?.map((channel) => <option key={channel.id} value={channel.id}>#{channel.name}</option>)}
          </SettingSelect>
        } />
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

      <div className="grid max-w-2xl gap-3" role="group" aria-label="Only if">
        {conditions.map((condition, index) => (
          <div key={index} className="grid gap-2 rounded-md border border-border p-3 sm:grid-cols-[12rem_1fr_auto] sm:items-center">
            <SettingSelect aria-label={`Condition ${index + 1}`} value={condition.type}
              onChange={(event) => {
                const type = event.target.value as WorkflowCondition["type"];
                setCondition(index, type === "text_contains" || type === "text_excludes" ? { type, value: "" } : { type, userId: "" });
              }}>
              {kind !== "member_joined" && <option value="text_contains">The text contains</option>}
              {kind !== "member_joined" && <option value="text_excludes">The text does not contain</option>}
              <option value="person_is">It was done by</option>
              <option value="person_is_not">It was not done by</option>
            </SettingSelect>
            {condition.type === "text_contains" || condition.type === "text_excludes" ? (
              <Input aria-label={`Condition ${index + 1} text`} value={condition.value} maxLength={60} placeholder="A word or phrase" onChange={(event) => setCondition(index, { ...condition, value: event.target.value })} />
            ) : (
              <SettingSelect aria-label={`Condition ${index + 1} person`} value={condition.userId} onChange={(event) => setCondition(index, { ...condition, userId: event.target.value })}>
                <option value="">Choose a person…</option>
                {people?.map((person) => <option key={person.id} value={person.id}>{person.displayName}</option>)}
              </SettingSelect>
            )}
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove condition ${index + 1}`} onClick={() => setConditions((all) => all.filter((_, i) => i !== index))}><X /></Button>
          </div>
        ))}
        {conditions.length < MAX_CONDITIONS && (
          <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => setConditions((all) => [...all, kind === "member_joined" ? { type: "person_is_not", userId: "" } : { type: "text_contains", value: "" }])}>
            <Plus /> Only if…
          </Button>
        )}
      </div>

      <div className="grid max-w-2xl gap-3" role="group" aria-label="Steps">
        {actions.map((action, index) => (
          <div key={index} className="grid gap-2 rounded-md border border-border p-3">
            <div className="flex items-center justify-between text-sm font-medium">
              Step {index + 1}
              {actions.length > 1 && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove step ${index + 1}`} onClick={() => setActions((all) => all.filter((_, i) => i !== index))}><X /></Button>}
            </div>
            <SettingSelect aria-label={`Step ${index + 1} does`} value={action.type}
              onChange={(event) => setAction(index, event.target.value === "post_message" ? { type: "post_message", channelId: action.channelId, text: "" } : { type: "create_card", channelId: action.channelId, columnId: "", title: "" })}>
              <option value="post_message">Post a message</option>
              <option value="create_card">Add a card to a board</option>
            </SettingSelect>
            <SettingSelect aria-label={`Step ${index + 1} channel`} value={action.channelId}
              onChange={(event) => setAction(index, action.type === "create_card" ? { ...action, channelId: event.target.value, columnId: "" } : { ...action, channelId: event.target.value })}>
              <option value="">In which channel…</option>
              {channels?.map((channel) => <option key={channel.id} value={channel.id}>#{channel.name}</option>)}
            </SettingSelect>
            {action.type === "post_message" ? (
              <Input aria-label={`Step ${index + 1} message`} value={action.text} maxLength={2000} placeholder="Message, e.g. {{user}} finished {{card}}" onChange={(event) => setAction(index, { ...action, text: event.target.value })} />
            ) : (
              <>
                <ColumnSelect id={`wf-step-${index}-column`} channelId={action.channelId} value={action.columnId} onChange={(columnId) => setAction(index, { ...action, columnId })} />
                <Input aria-label={`Step ${index + 1} card title`} value={action.title} maxLength={200} placeholder="Card title, e.g. Follow up on {{card}}" onChange={(event) => setAction(index, { ...action, title: event.target.value })} />
              </>
            )}
          </div>
        ))}
        {actions.length < 5 && <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => setActions((all) => [...all, { ...EMPTY_ACTION }])}><Plus /> Add a step</Button>}
      </div>
      {editingId && <p className="max-w-2xl text-xs text-fg-muted">Changing a workflow. Saving new steps makes you the person it runs as, so every channel it names must be one you are in.</p>}
      <div className="flex gap-2">
        <Button onClick={() => void add()} disabled={!canAdd || isBusy}>{isBusy ? <Loader2 className="animate-spin" /> : <WorkflowIcon />} {editingId ? "Update workflow" : "Save workflow"}</Button>
        {editingId && <Button type="button" variant="secondary" onClick={clearForm} disabled={isBusy}>Cancel</Button>}
      </div>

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
