/**
 * The most one upload can be, whatever the workspace setting says.
 *
 * The server holds a whole file in memory while it reads and scans it (about twice its size), and the malware
 * scanner refuses a stream over its StreamMaxLength (100 MB by default). Raising this means raising both, and the
 * request limit in the proxy (Caddy `request_body max_size`), which must stay above it.
 */
export const MAX_UPLOAD_MB = 100;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
