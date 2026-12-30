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
- [ ] **Read receipts / "seen by"** — per-message or per-channel. Probably off
  by default in large channels, on in DMs/small groups, to avoid a privacy and
  performance surprise at scale.
- [x] **Voice messages** — built 2026-12-30: a mic button records and attaches
  like any file; the file-serving route now plays a real audio file inline
  instead of forcing a download. See [docs/features.md](features.md#voice-messages).
- [ ] **Inline message translation** — translate one incoming message in place.
  Useful for shared channels between workspaces, which already exist.

## Boards (flagged earlier as not done)

- [ ] Labels and per-card checklists on task board cards.
- [ ] A playbook *edit* screen (today it's API-only).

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
