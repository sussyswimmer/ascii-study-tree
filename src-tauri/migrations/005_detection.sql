-- Migration 005 (P5): rules gain a flag and their own order, and an auto session keeps the time
-- of its last STUDY sample, so a launch can close one left open where it ended.
-- flag: 'manual' on an allow rule counts only in a manual session (decision 43); 'mapped' on a
-- block rule counts as study when a map rule matches the same sample (spec 2.7).
-- Rule order is sort, then id. No earlier build wrote rules, so every row starts at sort 0.
ALTER TABLE rules ADD COLUMN flag TEXT CHECK(flag IN ('manual','mapped'));
ALTER TABLE rules ADD COLUMN sort INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sessions ADD COLUMN last_study_at INTEGER;
