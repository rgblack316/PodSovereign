-- Freeing storage: kept originals of processed episodes can be deleted after a number of days.
-- Site setting: NULL or 0 = keep them. Show setting: NULL = follow the site, 0 = keep this show's forever, N = delete after N days.
ALTER TABLE site_settings ADD COLUMN original_retention_days integer CHECK (original_retention_days IS NULL OR original_retention_days BETWEEN 0 AND 3650);
ALTER TABLE podcasts ADD COLUMN original_retention_days integer CHECK (original_retention_days IS NULL OR original_retention_days BETWEEN 0 AND 3650);
ALTER TABLE auphonic_jobs ADD COLUMN original_deleted_at timestamptz;
