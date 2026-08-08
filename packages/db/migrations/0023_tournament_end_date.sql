-- 0023_tournament_end_date.sql
--
-- tournaments stored a single event_date, so events exported to the meta by
-- apps/tournament (source 'native') reached classifyMetaEvent with no
-- duration and could never be classified. Same hole as meta_events had before
-- 0021/0022: a league run in-platform would sit in the meta permanently.
--
-- Nullable. A tournament with no end date is treated as ending the day it
-- starts, which is what a one-day event is and what every existing row means.

ALTER TABLE tournaments ADD COLUMN end_date INTEGER;
