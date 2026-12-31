# Feature ideas (not yet built)

Brainstormed 2026-12-30. None of this duplicates what already exists — pinning,
saved/bookmarked messages, typing indicators, calls/huddles, task boards,
workflows/playbooks, SCIM/SSO, DLP, legal holds, compliance export, OAuth apps,
webhooks, teams, shared channels and guest accounts are all already in
[docs/features.md](features.md).

## Messaging gaps (easy wins)

- [x] **Polls** — built 2026-12-30: `/poll` in the composer, single-select
  voting with live counts over the socket, closes by time or vote count. See
  [docs/features.md](features.md#polls).
- [x] **Read receipts / "seen by"** — built 2026-12-30: reuses the existing
  unread-count read cursor, shown only in a DM/group DM or a channel small
  enough to stay meaningful. See [docs/features.md](features.md#read-receipts).
- [x] **Voice messages** — built 2026-12-30: a mic button records and attaches
  like any file; the file-serving route now plays a real audio file inline
  instead of forcing a download. See [docs/features.md](features.md#voice-messages).
- [x] **Inline message translation** — built 2026-12-30: "Translate to…" on any
  message, via DeepL (needs `DEEPL_API_KEY`). See
  [docs/features.md](features.md#inline-translation).

## Boards (flagged earlier as not done)

- [x] Labels and per-card checklists on task board cards — built 2026-12-30.
  See [docs/features.md](features.md#board-labels-and-checklists).
- [x] A playbook *edit* screen — built 2026-12-30: an edit button next to
  each playbook in the board's Playbooks panel (name + steps, same inline
  form style as a card). The API already supported it
  (`PATCH /playbooks/{id}`); this was frontend-only.
- [x] Table and calendar views for a board, alongside the existing Kanban
  columns (Mattermost/Focalboard-style view switching) — built 2026-12-30.
  Frontend-only: both views are built from the same board data the Kanban
  view already fetches. See
  [docs/features.md](features.md#board-labels-and-checklists).
- [x] A workspace-wide **Boards** section ("My tasks") — built 2026-12-31: a
  sidebar entry, next to Threads/Mentions, that lists every card assigned to
  you or that you assigned to someone else, across every channel's board at
  once, instead of having to open each channel to find your tasks. See
  [docs/features.md](features.md#boards-my-tasks).

## Search & discovery

- [ ] **Saved searches / search alerts** — e.g. "notify me when someone
  mentions 'invoice' in #finance". Could lean on the existing DLP keyword
  scanning infrastructure.
- [ ] **Jump to date** in a channel's history, not just scrolling.

## Admin / ops

- [ ] **Per-channel retention overrides** — retention is workspace-wide today;
  legal/compliance often wants one channel kept forever and another purged in
  30 days.
- [ ] **Scheduled audit log export** (daily/weekly to S3 or a webhook), not
  only the on-demand compliance export that exists now.
- [ ] **Member directory / org chart** built on the existing Teams feature,
  with manager/reports fields.

## Priority

Polls recommended first: self-contained, doesn't touch the security-sensitive
surfaces (webhooks, OAuth, SCIM), reuses infrastructure already trusted
(messages, reactions, permissions), and one of the most commonly requested
chat features missing today.
