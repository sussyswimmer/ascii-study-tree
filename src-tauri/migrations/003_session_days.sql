-- Migration 003 (P3): the counted seconds each session put on each local day, written by the
-- tick that counted them, in the same transaction as the day's `daily` row. A subject's week
-- (leaf density) is read from these, so it agrees with `daily` even when a capped gap or a
-- pause means a session's focus was not one span from its start. Sessions from before this
-- migration have no rows and are laid out on [started_at, started_at + focused_s) instead.
CREATE TABLE session_days (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id),
  date TEXT NOT NULL, focused_s INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, device_id TEXT NOT NULL);
CREATE UNIQUE INDEX session_day ON session_days(session_id, date);
