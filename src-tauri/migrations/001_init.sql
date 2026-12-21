-- Migration 001: the schema in CLAUDE.md 3.3, verbatim. Applied once, tracked by PRAGMA user_version.
-- Sync rules: UUIDv7 ids, updated_at, deleted_at (soft delete), device_id. Times are Unix ms UTC.
-- No column ever holds a raw window title or URL.
CREATE TABLE sections (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE subjects (id TEXT PRIMARY KEY, section_id TEXT REFERENCES sections(id),
  name TEXT NOT NULL, color TEXT NOT NULL, sort INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE rules (id TEXT PRIMARY KEY, kind TEXT CHECK(kind IN ('allow','block','map')),
  match_on TEXT CHECK(match_on IN ('app','title')), pattern TEXT NOT NULL, label TEXT NOT NULL,
  subject_id TEXT REFERENCES subjects(id), enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, subject_id TEXT REFERENCES subjects(id),
  source TEXT CHECK(source IN ('manual','auto')), started_at INTEGER NOT NULL, ended_at INTEGER,
  focused_s INTEGER NOT NULL DEFAULT 0, idle_s INTEGER NOT NULL DEFAULT 0,
  distracted_s INTEGER NOT NULL DEFAULT 0, longest_run_s INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  status TEXT CHECK(status IN ('open','inbox','planted','discarded')) NOT NULL,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE runs (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id),
  started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, ended_by TEXT);   -- unbroken focus runs
CREATE TABLE blocks (id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id),
  rule_id TEXT NOT NULL REFERENCES rules(id), at INTEGER NOT NULL,
  response TEXT CHECK(response IN ('back','allow5','ignored')), device_id TEXT NOT NULL);
CREATE TABLE plants (id TEXT PRIMARY KEY, session_id TEXT REFERENCES sessions(id),
  species TEXT NOT NULL, rarity TEXT NOT NULL, slot INTEGER NOT NULL, planted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, deleted_at INTEGER, device_id TEXT NOT NULL);
CREATE TABLE tree (id TEXT PRIMARY KEY, seed INTEGER NOT NULL, total_points INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, device_id TEXT NOT NULL);
CREATE TABLE unlocks (id TEXT PRIMARY KEY, kind TEXT CHECK(kind IN ('species','animal','decor')),
  ref TEXT NOT NULL, at INTEGER NOT NULL, device_id TEXT NOT NULL);
CREATE TABLE daily (date TEXT PRIMARY KEY, focused_s INTEGER NOT NULL, goal_s INTEGER NOT NULL,
  streak_day INTEGER NOT NULL, freeze_used INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
CREATE TABLE events (id TEXT PRIMARY KEY, at INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
