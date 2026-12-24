-- Migration 002: the database itself refuses a second open session, whatever process asks.
-- Any extra open sessions an earlier build let in are closed first, as a launch closes them:
-- at started_at + focused_s, 'planted' from 10 focused minutes (600 s), else 'discarded'.
-- The earliest open session stays open for the launch to close with its points.
UPDATE sessions
SET status = CASE WHEN focused_s >= 600 THEN 'planted' ELSE 'discarded' END,
    ended_at = started_at + focused_s * 1000,
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER),
    device_id = COALESCE((SELECT value FROM settings WHERE key = 'device_id'), device_id)
WHERE status = 'open'
  AND id IS NOT (SELECT id FROM sessions WHERE status = 'open' ORDER BY started_at, id LIMIT 1);
CREATE UNIQUE INDEX one_open_session ON sessions(status) WHERE status = 'open';
