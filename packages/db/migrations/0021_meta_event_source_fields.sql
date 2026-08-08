-- 0021_meta_event_source_fields.sql
--
-- meta_events stored one `date` column (dates.end). BCP sends dates.start too,
-- and scrape.ts discarded it — so event DURATION, the only field that
-- distinguishes a league from a tournament, was thrown away at ingest.
--
-- Measured over all 403 scraped events: longest real tournament 3.4 days
-- (LVO 2025), shortest league 30.3 days, and nothing whatsoever in between.
-- Every other candidate was flat — format.leagueEvent is `false` on all 400
-- events that fetched, including "TAGS 40K League, Season 2" at 178 days.
--
-- The rest of these columns are cheap scalars the same payload already
-- carried. They are stored because re-reading them costs a 403-call backfill
-- against a rate-limited API, which is a worse trade than four extra columns.

ALTER TABLE meta_events ADD COLUMN start_date INTEGER;

-- Derived by classifyMetaEvent(); one function owns the rule so the stored
-- flag can never disagree with the logic that set it.
ALTER TABLE meta_events ADD COLUMN is_excluded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE meta_events ADD COLUMN exclusion_reason TEXT;

ALTER TABLE meta_events ADD COLUMN is_online INTEGER;
ALTER TABLE meta_events ADD COLUMN is_team_event INTEGER;
ALTER TABLE meta_events ADD COLUMN gwo_event INTEGER;
ALTER TABLE meta_events ADD COLUMN pairing_style TEXT;
ALTER TABLE meta_events ADD COLUMN current_round INTEGER;
ALTER TABLE meta_events ADD COLUMN status_started INTEGER;
ALTER TABLE meta_events ADD COLUMN status_ended INTEGER;
ALTER TABLE meta_events ADD COLUMN players_checked_in INTEGER;
ALTER TABLE meta_events ADD COLUMN players_active INTEGER;
ALTER TABLE meta_events ADD COLUMN players_dropped INTEGER;
ALTER TABLE meta_events ADD COLUMN external_url TEXT;
ALTER TABLE meta_events ADD COLUMN scorecard_id TEXT;
ALTER TABLE meta_events ADD COLUMN owner_name TEXT;
ALTER TABLE meta_events ADD COLUMN source_created_at INTEGER;
ALTER TABLE meta_events ADD COLUMN source_updated_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_meta_events_excluded_date
  ON meta_events(is_excluded, date);
