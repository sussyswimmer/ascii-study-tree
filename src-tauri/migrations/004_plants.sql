-- Migration 004 (P4): at most one plant per session, and each species or animal found once.
-- No earlier build wrote `plants` or `unlocks`, so no garden holds rows these refuse. Plants
-- with no session (none yet) are not limited: SQLite lets NULLs repeat in a unique index.
-- A deleted plant still holds its session: a session plants once, ever.
CREATE UNIQUE INDEX plant_per_session ON plants(session_id);
CREATE UNIQUE INDEX unlock_once ON unlocks(kind, ref);
