-- Podnews migration code of practice: tell the original owner an import is starting.
ALTER TABLE import_jobs ADD COLUMN notified_at timestamptz;
