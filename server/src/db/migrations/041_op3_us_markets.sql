-- US downloads by state and market (Nielsen DMA), from the region and metro code on OP3's download records.
-- Only US downloads are stored here; op3_daily keeps the country counts for everything.
CREATE TABLE op3_daily_us (
  podcast_id uuid NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
  day        date NOT NULL,            -- UTC day
  region     text NOT NULL DEFAULT '', -- two-letter state code; '' = unknown
  metro      text NOT NULL DEFAULT '', -- three-digit DMA code; '' = unknown
  downloads  integer NOT NULL,
  PRIMARY KEY (podcast_id, day, region, metro)
);

-- Earlier days were saved without them, so each show's history is read once more (in the background, a bit at a time).
UPDATE podcasts SET op3_history_at = NULL WHERE op3_synced_until IS NOT NULL;
