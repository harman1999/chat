-- What malware scanning concluded about each stored file, so files that were stored before scanning
-- was switched on (or while the scanner was allowed to fail open) can be found and checked later
-- (scripts/rescan-files.ts), and an infected one can be refused instead of served.
--   NULL      never scanned
--   'clean'   scanned, nothing found (scanned_at says when; a newer scan may know more)
--   'infected' scanned and flagged: no longer served to anyone
ALTER TABLE attachments
  ADD COLUMN IF NOT EXISTS scan_status    text CHECK (scan_status IN ('clean', 'infected')),
  ADD COLUMN IF NOT EXISTS scanned_at     timestamptz,
  ADD COLUMN IF NOT EXISTS scan_signature text;
