"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Calendar, KanbanSquare, ListChecks, Loader2, Pencil, Plus, Table2, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/hooks";
import { boardService, channelService, playbookService } from "@/services";
import type { Playbook } from "@/services";
import type { BoardCard, BoardColumn, BoardLabel } from "@/services";
import { cn } from "@/lib/utils";
import type { Channel } from "@/types";

const today = () => new Date().toISOString().slice(0, 10);
/** What a dragged card carries: its id. */
const DRAG_TYPE = "application/x-helix-card";
const select = "h-8 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg";

const LABEL_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export const LABEL_COLOR_CLASSES: Record<string, string> = {
  red: "bg-red-500", orange: "bg-orange-500", yellow: "bg-yellow-500", green: "bg-green-500",
  blue: "bg-blue-500", purple: "bg-purple-500", gray: "bg-gray-500",
};

type View = "board" | "table" | "calendar";
const VIEWS: { id: View; label: string; icon: typeof KanbanSquare }[] = [
  { id: "board", label: "Board", icon: KanbanSquare },
  { id: "table", label: "Table", icon: Table2 },
  { id: "calendar", label: "Calendar", icon: Calendar },
];

/** A scrollable checkbox list of people a card (or task) can be given to, with a "select all" toggle. */
export function AssigneePicker({ people, selectedIds, onChange, readOnly }: {
  people: { id: string; label: string }[]; selectedIds: string[]; onChange: (ids: string[]) => void; readOnly?: boolean;
}) {
  const allSelected = people.length > 0 && people.every((person) => selectedIds.includes(person.id));
  const toggle = (id: string) => onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border p-1.5">
      <div className="flex items-center justify-between px-0.5">
        <span className="text-2xs font-medium text-fg-subtle">Assigned to</span>
        {!readOnly && people.length > 0 && (
          <button type="button" className="text-2xs text-accent hover:underline" onClick={() => onChange(allSelected ? [] : people.map((person) => person.id))}>
            {allSelected ? "Clear all" : "Select all"}
          </button>
        )}
      </div>
      <div className="flex max-h-28 flex-col gap-0.5 overflow-y-auto">
        {people.length === 0 && <span className="px-0.5 text-xs text-fg-subtle">Nobody available</span>}
        {people.map((person) => (
          <label key={person.id} className="flex items-center gap-1.5 rounded px-0.5 py-0.5 text-xs hover:bg-surface-hover">
            <input type="checkbox" disabled={readOnly} checked={selectedIds.includes(person.id)} onChange={() => toggle(person.id)} />
            {person.label}
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * The channel's task board, filling the centre column in place of the message list — a page
 * within the conversation, not a popup over it. `onBack` returns to chat for this same channel.
 */
export function BoardView({ conversation, initialCardId, onBack }: { conversation: Channel; initialCardId?: string | null; onBack: () => void }) {
  const queryClient = useQueryClient();
  const key = ["board", conversation.id];
  const readOnly = conversation.isArchived;
  const { data: columns, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => boardService.get(conversation.id) });
  const { data: members } = useQuery({ queryKey: ["channel-members", conversation.id], queryFn: () => channelService.members(conversation.id) });
  const { data: labels } = useQuery({ queryKey: [...key, "labels"], queryFn: () => boardService.labels(conversation.id) });
  const [editing, setEditing] = useState<string | null>(null);
  const [newColumn, setNewColumn] = useState("");
  const [showPlaybooks, setShowPlaybooks] = useState(false);
  const [view, setView] = useState<View>("board");
  /** Table and calendar open a card by switching back to the board view with it already expanded — the editing UI lives only there. */
  const openCard = (cardId: string) => { setView("board"); setEditing(cardId); };
  /**
   * Arriving from "My tasks" with a card to open straight away — applied once per distinct id,
   * adjusted during render (React's documented way to react to a prop change) rather than in an
   * effect, so it takes effect before the first paint instead of causing a second render.
   */
  const [appliedCardId, setAppliedCardId] = useState<string | null>(null);
  if (initialCardId && initialCardId !== appliedCardId) {
    setAppliedCardId(initialCardId);
    openCard(initialCardId);
  }

  /** Runs a change, then shows the board as the server now has it. */
  const change = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
    } catch (error) {
      toast.error(failure, { description: (error as { message?: string })?.message });
    } finally {
      await queryClient.invalidateQueries({ queryKey: key });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface" role="region" aria-label="Task board">
      <header className="flex flex-col gap-2 border-b border-border px-3 py-2.5 sm:px-4">
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Back to chat" onClick={onBack}><ArrowLeft /></Button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-md font-semibold tracking-tight text-fg">Board · {conversation.name}</h1>
            <p className="truncate text-2xs text-fg-subtle">{readOnly ? "This channel is archived, so its board is read-only." : "Everyone in the channel can add and move cards."}</p>
          </div>
          {view === "board" && (
            <Button type="button" variant="secondary" size="sm" aria-expanded={showPlaybooks} onClick={() => setShowPlaybooks((on) => !on)}>
              <ListChecks /> Playbooks
            </Button>
          )}
        </div>
        <div className="flex gap-1" role="tablist" aria-label="Board view">
          {VIEWS.map(({ id, label, icon: Icon }) => (
            <Button key={id} type="button" role="tab" aria-selected={view === id} variant={view === id ? "secondary" : "ghost"} size="sm" onClick={() => setView(id)}>
              <Icon /> {label}
            </Button>
          ))}
        </div>
      </header>
      {isLoading && <div className="grid flex-1 place-items-center"><Loader2 className="size-5 animate-spin text-fg-subtle" /></div>}
      {isError && <p className="p-5 text-sm text-danger">The board could not be loaded.</p>}
      {columns && view === "board" && (
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
          {columns.map((column) => (
            <Column key={column.id} column={column} columns={columns} readOnly={readOnly} editing={editing} setEditing={setEditing}
              members={members ?? []} labels={labels ?? []} channelId={conversation.id} change={change} />
          ))}
          {showPlaybooks && <Playbooks channelId={conversation.id} readOnly={readOnly} change={change} onRan={() => setShowPlaybooks(false)} />}
          {!readOnly && (
            <form className="flex w-56 shrink-0 flex-col gap-2" onSubmit={(event) => {
              event.preventDefault();
              const name = newColumn.trim();
              if (name) void change(() => boardService.addColumn(conversation.id, name), "Could not add the column").then(() => setNewColumn(""));
            }}>
              <Input aria-label="New column name" placeholder="New column" maxLength={60} value={newColumn} onChange={(event) => setNewColumn(event.target.value)} />
              <Button type="submit" variant="secondary" size="sm" disabled={!newColumn.trim()}><Plus /> Add column</Button>
            </form>
          )}
        </div>
      )}
      {columns && view === "table" && <TableView columns={columns} onOpenCard={openCard} />}
      {columns && view === "calendar" && <CalendarView columns={columns} onOpenCard={openCard} />}
    </div>
  );
}

type Change = (action: () => Promise<unknown>, failure: string) => Promise<void>;

function Column({ column, columns, readOnly, editing, setEditing, members, labels, channelId, change }: {
  column: BoardColumn; columns: BoardColumn[]; readOnly: boolean; editing: string | null; setEditing: (id: string | null) => void;
  members: { id: string; displayName?: string; name?: string }[]; labels: BoardLabel[]; channelId: string; change: Change;
}) {
  const [title, setTitle] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  return (
    <section aria-label={column.name} className={cn("flex w-64 shrink-0 flex-col rounded-lg bg-surface-sunken p-2", over && "ring-2 ring-accent")}
      onDragOver={(event) => { if (!readOnly && event.dataTransfer.types.includes(DRAG_TYPE)) { event.preventDefault(); setOver(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => {
        setOver(false);
        const cardId = event.dataTransfer.getData(DRAG_TYPE);
        if (readOnly || !cardId) return;
        event.preventDefault();
        // Dropped on a card: take its place. Dropped on the column: go to the end.
        const overId = (event.target as HTMLElement).closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
        const others = column.cards.filter((card) => card.id !== cardId);
        const index = overId ? others.findIndex((card) => card.id === overId) : -1;
        void change(() => boardService.updateCard(channelId, cardId, { columnId: column.id, position: index === -1 ? others.length : index }), "Could not move the card");
      }}>
      <header className="mb-2 flex items-center gap-1 px-1">
        {name === null ? (
          <button type="button" disabled={readOnly} className="flex-1 truncate text-left text-sm font-semibold" onClick={() => setName(column.name)}>
            {column.name} <span className="font-normal text-fg-subtle">{column.cards.length}</span>
          </button>
        ) : (
          <Input autoFocus aria-label="Column name" className="h-7 flex-1 text-sm" value={name} maxLength={60} onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") setName(null); }}
            onBlur={() => { const next = name.trim(); setName(null); if (next && next !== column.name) void change(() => boardService.renameColumn(channelId, column.id, next), "Could not rename the column"); }} />
        )}
        {!readOnly && column.cards.length === 0 && (
          <Button variant="ghost" size="icon-sm" aria-label={`Remove column ${column.name}`} onClick={() => void change(() => boardService.removeColumn(channelId, column.id), "Could not remove the column")}><Trash2 /></Button>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {column.cards.map((card) => (
          <Card key={card.id} card={card} columnId={column.id} columns={columns} readOnly={readOnly} open={editing === card.id}
            setOpen={(on) => setEditing(on ? card.id : null)} members={members} labels={labels} channelId={channelId} change={change} />
        ))}
      </div>
      {!readOnly && (
        <form className="mt-2 flex gap-1" onSubmit={(event) => {
          event.preventDefault();
          const text = title.trim();
          if (text) void change(() => boardService.addCard(channelId, column.id, text), "Could not add the card").then(() => setTitle(""));
        }}>
          <Input aria-label={`New task in ${column.name}`} className="h-8 text-xs" placeholder="Add task" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
          <Button type="submit" size="icon-sm" variant="secondary" aria-label="Add task" disabled={!title.trim()}><Plus /></Button>
        </form>
      )}
    </section>
  );
}

function Card({ card, columnId, columns, readOnly, open, setOpen, members, labels, channelId, change }: {
  card: BoardCard; columnId: string; columns: BoardColumn[]; readOnly: boolean; open: boolean; setOpen: (open: boolean) => void;
  members: { id: string; displayName?: string; name?: string }[]; labels: BoardLabel[]; channelId: string; change: Change;
}) {
  const [draft, setDraft] = useState({ title: card.title, description: card.description, assigneeIds: card.assignees.map((a) => a.id), dueDate: card.dueDate ?? "" });
  const overdue = card.dueDate !== null && card.dueDate < today();
  if (!open) {
    return (
      <button type="button" data-card-id={card.id} draggable={!readOnly}
        onDragStart={(event) => { event.dataTransfer.setData(DRAG_TYPE, card.id); event.dataTransfer.effectAllowed = "move"; }}
        onClick={() => { setDraft({ title: card.title, description: card.description, assigneeIds: card.assignees.map((a) => a.id), dueDate: card.dueDate ?? "" }); setOpen(true); }}
        className="rounded-md border border-border bg-surface p-2 text-left text-sm shadow-sm hover:bg-surface-hover">
        {card.labels.length > 0 && (
          <div className="mb-1 flex flex-wrap gap-1">
            {card.labels.map((label) => (
              <span key={label.id} className={cn("rounded-full px-1.5 py-0.5 text-[0.5625rem] font-medium text-white", LABEL_COLOR_CLASSES[label.color])}>{label.name}</span>
            ))}
          </div>
        )}
        <div className="break-words">{card.title}</div>
        {(card.assignees.length > 0 || card.dueDate || card.commentCount > 0 || card.checklistTotal > 0) && (
          <div className="mt-1 flex justify-between gap-2 text-2xs text-fg-subtle">
            <span className="truncate">{card.assignees.map((a) => a.displayName).join(", ")}</span>
            <span className="flex shrink-0 gap-2">
              {card.checklistTotal > 0 && <span className={cn(card.checklistDone === card.checklistTotal && "text-success")}>{card.checklistDone}/{card.checklistTotal}</span>}
              {card.commentCount > 0 && <span>{card.commentCount} {card.commentCount === 1 ? "comment" : "comments"}</span>}
            </span>
            {card.dueDate && <span className={cn(overdue && "font-semibold text-danger")}>{overdue ? "Overdue · " : "Due "}{card.dueDate}</span>}
          </div>
        )}
      </button>
    );
  }
  return (
    <form className="flex flex-col gap-1.5 rounded-md border border-accent bg-surface p-2" onSubmit={(event) => {
      event.preventDefault();
      const title = draft.title.trim();
      if (!title) return;
      void change(() => boardService.updateCard(channelId, card.id, { title, description: draft.description, assigneeIds: draft.assigneeIds, dueDate: draft.dueDate || null }), "Could not save the card");
      setOpen(false);
    }}>
      <Input aria-label="Title" className="h-8 text-sm" value={draft.title} maxLength={200} disabled={readOnly} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
      <textarea aria-label="Description" rows={3} maxLength={4000} disabled={readOnly} value={draft.description} placeholder="Description"
        className="w-full rounded-md border border-border bg-surface p-2 text-xs" onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
      <AssigneePicker people={members.map((member) => ({ id: member.id, label: member.displayName ?? member.name ?? member.id }))}
        selectedIds={draft.assigneeIds} onChange={(assigneeIds) => setDraft({ ...draft, assigneeIds })} readOnly={readOnly} />
      <Input aria-label="Due date" type="date" className="h-8 text-xs" disabled={readOnly} value={draft.dueDate} onChange={(event) => setDraft({ ...draft, dueDate: event.target.value })} />
      {!readOnly && (
        <select aria-label="Move to" className={select} value={columnId} onChange={(event) => { setOpen(false); void change(() => boardService.updateCard(channelId, card.id, { columnId: event.target.value }), "Could not move the card"); }}>
          {columns.map((column) => <option key={column.id} value={column.id}>Move to: {column.name}</option>)}
        </select>
      )}
      <LabelPicker channelId={channelId} cardId={card.id} labels={labels} selected={card.labels} readOnly={readOnly} change={change} />
      <Checklist channelId={channelId} cardId={card.id} readOnly={readOnly} />
      <Comments channelId={channelId} cardId={card.id} readOnly={readOnly} />
      <div className="flex gap-1">
        {!readOnly && <Button type="submit" size="sm" className="flex-1">Save</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>{readOnly ? "Close" : "Cancel"}</Button>
        {!readOnly && <Button type="button" size="icon-sm" variant="ghost" aria-label="Delete card" onClick={() => void change(() => boardService.removeCard(channelId, card.id), "Could not delete the card")}><Trash2 /></Button>}
      </div>
    </form>
  );
}

/** Every card, across every column, as rows — for scanning or sorting the whole board at once. */
function TableView({ columns, onOpenCard }: { columns: BoardColumn[]; onOpenCard: (cardId: string) => void }) {
  const todayStr = today();
  const rows = columns.flatMap((column) => column.cards.map((card) => ({ ...card, columnName: column.name })));
  if (rows.length === 0) return <div className="grid flex-1 place-items-center text-sm text-fg-subtle">No cards yet.</div>;
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-left text-2xs font-medium uppercase tracking-wide text-fg-subtle">
            <th className="px-2 py-1.5">Title</th>
            <th className="px-2 py-1.5">Column</th>
            <th className="px-2 py-1.5">Assignee</th>
            <th className="px-2 py-1.5">Due date</th>
            <th className="px-2 py-1.5">Labels</th>
            <th className="px-2 py-1.5">Checklist</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((card) => (
            <tr key={card.id} className="cursor-pointer border-b border-border hover:bg-surface-hover" onClick={() => onOpenCard(card.id)}>
              <td className="max-w-xs truncate px-2 py-1.5 font-medium">{card.title}</td>
              <td className="px-2 py-1.5 text-fg-muted">{card.columnName}</td>
              <td className="px-2 py-1.5 text-fg-muted">{card.assignees.length > 0 ? card.assignees.map((a) => a.displayName).join(", ") : "—"}</td>
              <td className={cn("px-2 py-1.5", card.dueDate && card.dueDate < todayStr ? "font-semibold text-danger" : "text-fg-muted")}>{card.dueDate ?? "—"}</td>
              <td className="px-2 py-1.5">
                <div className="flex flex-wrap gap-1">
                  {card.labels.map((label) => (
                    <span key={label.id} className={cn("rounded-full px-1.5 py-0.5 text-[0.625rem] font-medium text-white", LABEL_COLOR_CLASSES[label.color])}>{label.name}</span>
                  ))}
                </div>
              </td>
              <td className={cn("px-2 py-1.5", card.checklistTotal > 0 && card.checklistDone === card.checklistTotal ? "font-medium text-success" : "text-fg-muted")}>
                {card.checklistTotal > 0 ? `${card.checklistDone}/${card.checklistTotal}` : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Every card with a due date, laid out on a month grid; cards with none are listed below it. */
function CalendarView({ columns, onOpenCard }: { columns: BoardColumn[]; onOpenCard: (cardId: string) => void }) {
  const [month, setMonth] = useState(() => { const now = new Date(); return { year: now.getFullYear(), month: now.getMonth() }; });
  const cards = columns.flatMap((column) => column.cards);
  const byDate = new Map<string, BoardCard[]>();
  const undated: BoardCard[] = [];
  for (const card of cards) {
    if (!card.dueDate) { undated.push(card); continue; }
    byDate.set(card.dueDate, [...(byDate.get(card.dueDate) ?? []), card]);
  }
  const { year, month: m } = month;
  const startOffset = new Date(year, m, 1).getDay();
  const daysInMonth = new Date(year, m + 1, 0).getDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  const cells: (string | null)[] = [
    ...Array.from<null>({ length: startOffset }).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${year}-${pad(m + 1)}-${pad(i + 1)}`),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  const todayStr = today();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex items-center justify-between">
        <Button type="button" variant="ghost" size="sm" onClick={() => setMonth(m === 0 ? { year: year - 1, month: 11 } : { year, month: m - 1 })}>← Prev</Button>
        <h3 className="text-sm font-semibold">{new Date(year, m, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h3>
        <Button type="button" variant="ghost" size="sm" onClick={() => setMonth(m === 11 ? { year: year + 1, month: 0 } : { year, month: m + 1 })}>Next →</Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-2xs font-semibold uppercase text-fg-subtle">
        {WEEKDAYS.map((day) => <div key={day} className="px-1">{day}</div>)}
      </div>
      <div className="grid flex-1 grid-cols-7 gap-1">
        {cells.map((date, i) => (
          <div key={i} className={cn("flex min-h-20 flex-col gap-1 rounded-md border p-1", date === todayStr ? "border-accent" : "border-border", !date && "border-transparent")}>
            {date && <span className="text-2xs text-fg-subtle">{Number(date.slice(-2))}</span>}
            {date && (byDate.get(date) ?? []).map((card) => (
              <button key={card.id} type="button" onClick={() => onOpenCard(card.id)} className="truncate rounded bg-surface-sunken px-1 py-0.5 text-left text-2xs hover:bg-surface-hover">
                {card.title}
              </button>
            ))}
          </div>
        ))}
      </div>
      {undated.length > 0 && (
        <div className="border-t border-border pt-2">
          <h4 className="mb-1.5 text-2xs font-semibold uppercase text-fg-subtle">No due date</h4>
          <div className="flex flex-wrap gap-1.5">
            {undated.map((card) => (
              <button key={card.id} type="button" onClick={() => onOpenCard(card.id)} className="rounded-md bg-surface-sunken px-2 py-1 text-xs hover:bg-surface-hover">{card.title}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** This board's labels, toggled on or off this card; "+" defines a new one (shared by the whole board, up to 20). */
function LabelPicker({ channelId, cardId, labels, selected, readOnly, change }: {
  channelId: string; cardId: string; labels: BoardLabel[]; selected: Pick<BoardLabel, "id" | "name" | "color">[]; readOnly: boolean; change: Change;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState<(typeof LABEL_COLORS)[number]>("blue");
  const selectedIds = new Set(selected.map((label) => label.id));
  if (readOnly && labels.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 border-t border-border pt-1.5" aria-label="Labels">
      <div className="flex flex-wrap items-center gap-1">
        {labels.map((label) => {
          const on = selectedIds.has(label.id);
          return (
            <button key={label.id} type="button" disabled={readOnly}
              aria-pressed={on}
              onClick={() => void change(() => boardService.setCardLabel(channelId, cardId, label.id, !on), "Could not update the label")}
              className={cn("rounded-full px-1.5 py-0.5 text-[0.5625rem] font-medium text-white transition-opacity", LABEL_COLOR_CLASSES[label.color], !on && "opacity-30")}>
              {label.name}
            </button>
          );
        })}
        {!readOnly && (
          <button type="button" aria-label="New label" className="rounded-full border border-dashed border-border px-1.5 py-0.5 text-[0.5625rem] text-fg-subtle hover:text-fg" onClick={() => setAdding((on) => !on)}>
            +
          </button>
        )}
      </div>
      {adding && (
        <form className="flex items-center gap-1" onSubmit={(event) => {
          event.preventDefault();
          const trimmed = name.trim();
          if (!trimmed) return;
          void change(() => boardService.addLabel(channelId, trimmed, color), "Could not add the label").then(() => { setAdding(false); setName(""); });
        }}>
          <Input aria-label="Label name" className="h-7 flex-1 text-xs" maxLength={40} value={name} onChange={(event) => setName(event.target.value)} />
          <select aria-label="Label color" className={select} value={color} onChange={(event) => setColor(event.target.value as (typeof LABEL_COLORS)[number])}>
            {LABEL_COLORS.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
          <Button type="submit" size="sm" disabled={!name.trim()}>Add</Button>
        </form>
      )}
    </div>
  );
}

/** A card's checklist: plain items, checked off as they are done. Refreshes when the board does. */
function Checklist({ channelId, cardId, readOnly }: { channelId: string; cardId: string; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const key = ["board", channelId, "checklist", cardId];
  const { data: items } = useQuery({ queryKey: key, queryFn: () => boardService.checklist(channelId, cardId) });
  const [text, setText] = useState("");
  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
    } catch (error) {
      toast.error(failure, { description: (error as { message?: string })?.message });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["board", channelId] });
    }
  };
  if (readOnly && (items ?? []).length === 0) return null;
  return (
    <div className="flex flex-col gap-1 border-t border-border pt-1.5" aria-label="Checklist">
      {(items ?? []).map((item) => (
        <label key={item.id} className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={item.isDone} disabled={readOnly}
            onChange={(event) => void run(() => boardService.setChecklistItemDone(channelId, cardId, item.id, event.target.checked), "Could not update the item")} />
          <span className={cn("flex-1 break-words", item.isDone && "text-fg-subtle line-through")}>{item.text}</span>
          {!readOnly && (
            <button type="button" aria-label={`Delete ${item.text}`} className="text-fg-subtle hover:text-danger"
              onClick={() => void run(() => boardService.removeChecklistItem(channelId, cardId, item.id), "Could not delete the item")}>
              <Trash2 className="size-3" />
            </button>
          )}
        </label>
      ))}
      {!readOnly && (
        <Input aria-label="Add a checklist item" className="h-8 text-xs" placeholder="Add an item" maxLength={200} value={text} onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            const value = text.trim();
            if (value) void run(() => boardService.addChecklistItem(channelId, cardId, value), "Could not add the item").then(() => setText(""));
          }} />
      )}
    </div>
  );
}

/** A card's comments, oldest first, with a box to add one. Refreshes when the board does. */
function Comments({ channelId, cardId, readOnly }: { channelId: string; cardId: string; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const { data: me } = useCurrentUser();
  const key = ["board", channelId, "comments", cardId];
  const { data: comments } = useQuery({ queryKey: key, queryFn: () => boardService.comments(channelId, cardId) });
  const [text, setText] = useState("");
  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
    } catch (error) {
      toast.error(failure, { description: (error as { message?: string })?.message });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["board", channelId] });
    }
  };
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-1.5" aria-label="Comments">
      {(comments ?? []).map((comment) => (
        <div key={comment.id} className="rounded bg-surface-sunken p-1.5 text-xs">
          <div className="flex items-center justify-between gap-1 text-2xs text-fg-subtle">
            <span className="truncate font-semibold">{comment.authorName ?? "Someone"}</span>
            {!readOnly && comment.authorId === me?.id && (
              <button type="button" aria-label="Delete comment" className="hover:text-danger" onClick={() => void run(() => boardService.removeComment(channelId, cardId, comment.id), "Could not delete the comment")}><Trash2 className="size-3" /></button>
            )}
          </div>
          <p className="whitespace-pre-wrap break-words">{comment.body}</p>
        </div>
      ))}
      {!readOnly && (
        <div className="flex gap-1">
          <Input aria-label="Write a comment" className="h-8 text-xs" placeholder="Write a comment" maxLength={2000} value={text} onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const body = text.trim();
              if (body) void run(() => boardService.addComment(channelId, cardId, body), "Could not add the comment").then(() => setText(""));
            }} />
        </div>
      )}
    </div>
  );
}

/** The workspace's playbooks: run one here (a card per step), or make a new one. */
function Playbooks({ channelId, readOnly, change, onRan }: { channelId: string; readOnly: boolean; change: Change; onRan: () => void }) {
  const queryClient = useQueryClient();
  const { data: me } = useCurrentUser();
  const { data: playbooks } = useQuery({ queryKey: ["playbooks"], queryFn: () => playbookService.list() });
  const [name, setName] = useState("");
  const [steps, setSteps] = useState("");
  const lines = steps.split("\n").map((line) => line.trim()).filter(Boolean);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editSteps, setEditSteps] = useState("");
  const editLines = editSteps.split("\n").map((line) => line.trim()).filter(Boolean);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["playbooks"] });
  const attempt = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
      return true;
    } catch (error) {
      toast.error(failure, { description: (error as { message?: string })?.message });
      return false;
    }
  };
  return (
    <section aria-label="Playbooks" className="flex w-72 shrink-0 flex-col gap-2 rounded-lg border border-border bg-surface p-2">
      <h3 className="px-1 text-sm font-semibold">Playbooks</h3>
      <p className="px-1 text-2xs text-fg-subtle">Running one adds a card for each step to the first column.</p>
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
        {(playbooks ?? []).length === 0 && <p className="px-1 text-xs text-fg-subtle">No playbooks yet.</p>}
        {(playbooks ?? []).map((playbook: Playbook) =>
          editingId === playbook.id ? (
            <form key={playbook.id} className="flex flex-col gap-1.5 rounded-md border border-accent bg-surface p-1.5" onSubmit={(event) => {
              event.preventDefault();
              if (!editName.trim() || editLines.length === 0) return;
              void attempt(() => playbookService.update(playbook.id, { name: editName.trim(), steps: editLines }), "Could not save the playbook")
                .then((saved) => { if (saved) setEditingId(null); void refresh(); });
            }}>
              <Input aria-label="Playbook name" className="h-8 text-xs" maxLength={80} value={editName} onChange={(event) => setEditName(event.target.value)} />
              <textarea aria-label="Playbook steps" rows={4} className="w-full rounded-md border border-border bg-surface p-2 text-xs" placeholder="One step per line" value={editSteps} onChange={(event) => setEditSteps(event.target.value)} />
              <div className="flex gap-1">
                <Button type="submit" size="sm" disabled={!editName.trim() || editLines.length === 0}>Save</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditingId(null)}>Cancel</Button>
              </div>
            </form>
          ) : (
            <div key={playbook.id} className="rounded-md border border-border p-1.5">
              <div className="flex items-center gap-1">
                <span className="flex-1 truncate text-sm font-medium">{playbook.name}</span>
                {!readOnly && <Button type="button" size="sm" variant="secondary" aria-label={`Run ${playbook.name}`}
                  onClick={() => void change(() => playbookService.run(channelId, playbook.id), "Could not run the playbook").then(onRan)}>Run</Button>}
                {playbook.createdBy === me?.id && (
                  <>
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${playbook.name}`}
                      onClick={() => { setEditingId(playbook.id); setEditName(playbook.name); setEditSteps(playbook.steps.join("\n")); }}><Pencil /></Button>
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Delete ${playbook.name}`}
                      onClick={() => void attempt(() => playbookService.remove(playbook.id), "Could not delete the playbook").then(refresh)}><Trash2 /></Button>
                  </>
                )}
              </div>
              <p className="text-2xs text-fg-subtle">{playbook.steps.length} {playbook.steps.length === 1 ? "step" : "steps"}</p>
            </div>
          ),
        )}
      </div>
      <form className="flex flex-col gap-1.5 border-t border-border pt-2" onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim() || lines.length === 0) return;
        void attempt(() => playbookService.create(name.trim(), lines), "Could not save the playbook").then((saved) => { if (saved) { setName(""); setSteps(""); } void refresh(); });
      }}>
        <Input aria-label="Playbook name" className="h-8 text-xs" placeholder="New playbook name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        <textarea aria-label="Playbook steps" rows={4} className="w-full rounded-md border border-border bg-surface p-2 text-xs" placeholder="One step per line" value={steps} onChange={(event) => setSteps(event.target.value)} />
        <Button type="submit" size="sm" variant="secondary" disabled={!name.trim() || lines.length === 0}>Save playbook</Button>
      </form>
    </section>
  );
}
