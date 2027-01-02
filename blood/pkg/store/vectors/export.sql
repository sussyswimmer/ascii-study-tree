DELETE FROM blocks; DELETE FROM runs; DELETE FROM session_days; DELETE FROM plants; DELETE FROM sessions; DELETE FROM rules; DELETE FROM subjects;
DELETE FROM sections; DELETE FROM tree; DELETE FROM unlocks; DELETE FROM daily; DELETE FROM events; DELETE FROM settings;
INSERT INTO sections (id, name, sort, updated_at, deleted_at, device_id) VALUES ('sec', 'IB "HL" \ done', 0, 1800000000000, NULL, 'dev');
INSERT INTO subjects (id, section_id, name, color, sort, archived, points, updated_at, deleted_at, device_id)
  VALUES ('b', 'sec', 'Tiếng Việt 中文 🌱', '#a0c0e0', 1, 0, 9007199254740991, 5, NULL, 'dev');
INSERT INTO subjects (id, section_id, name, color, sort, archived, points, updated_at, deleted_at, device_id)
  VALUES ('a', NULL, 'tab' || char(9) || 'line' || char(10) || 'cr' || char(13) || char(8) || char(12), char(1) || char(31) || char(127) || char(8232) || '/', -3, 1, 0, -9223372036854775807, 7, 'dev');
INSERT INTO rules (id, kind, match_on, pattern, label, subject_id, enabled, updated_at, deleted_at, device_id, flag, sort)
  VALUES ('r', 'block', 'title', '- YouTube | / X', '', NULL, 1, 1, NULL, 'dev', 'mapped', 4);
INSERT INTO sessions (id, subject_id, source, started_at, ended_at, focused_s, idle_s, distracted_s, longest_run_s, points, status, updated_at, deleted_at, device_id, last_study_at)
  VALUES ('s', 'b', 'manual', 1800000000000, NULL, 600, 0, 0, 600, 10, 'open', 1800000600000, NULL, 'dev', NULL);
INSERT INTO runs (id, session_id, started_at, ended_at, ended_by) VALUES ('run', 's', 1800000000000, 1800000600000, NULL);
INSERT INTO blocks (id, session_id, rule_id, at, response, device_id, responded_at) VALUES ('k', 's', 'r', 1800000001000, NULL, 'dev', NULL);
INSERT INTO session_days (id, session_id, date, focused_s, updated_at, device_id) VALUES ('sd', 's', '2027-01-15', 600, 1, 'dev');
INSERT INTO plants (id, session_id, species, rarity, slot, planted_at, updated_at, deleted_at, device_id) VALUES ('p', NULL, 'daisy', 'common', 0, 2, 2, NULL, 'dev');
INSERT INTO tree (id, seed, total_points, updated_at, device_id) VALUES ('t', 4294967295, 10, 1, 'dev');
INSERT INTO unlocks (id, kind, ref, at, device_id) VALUES ('u', 'animal', 'snail', 3, 'dev');
INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at) VALUES ('2027-01-15', 600, 7200, 0, 0, 1);
INSERT INTO events (id, at, type, payload) VALUES ('e1', 4, 'seen', '{"points":{"a":0},"plants":1,"inbox":0}');
INSERT INTO events (id, at, type, payload) VALUES ('e2', 5, 'goal', NULL);
INSERT INTO settings (key, value, updated_at) VALUES ('goal.1', '45', 1);
INSERT INTO settings (key, value, updated_at) VALUES ('device_id', 'dev', 1);
INSERT INTO settings (key, value, updated_at) VALUES ('Z', '', -1);
-- What only a file changed by hand holds: fractions in number columns, a blob and bytes that are no text.
INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at) VALUES ('x1', 1.5, 0.00001, -0.25, 1e300, 1.5e-7);
INSERT INTO daily (date, focused_s, goal_s, streak_day, freeze_used, updated_at) VALUES ('x2', 0.1, 123456789.125, 1e30, 0.000012, 1e16 + 0.5);
INSERT INTO settings (key, value, updated_at) VALUES ('blob', X'68690001', 0.000001);
INSERT INTO settings (key, value, updated_at) VALUES ('bad', CAST(X'41ff42c32843e282' AS TEXT), 100000000000000000000.0);
