-- Migration 006 (P6): when Back to work or Allow 5 min was pressed, Unix ms on the sample clock.
-- NULL while the overlay shows, for one closed as 'ignored', and for rows answered before this
-- migration (the stats use the time the overlay came up for those).
ALTER TABLE blocks ADD COLUMN responded_at INTEGER;
