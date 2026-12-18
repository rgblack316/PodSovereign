-- Audio processing on this server (ffmpeg) as an alternative to Auphonic.
-- Jobs share the auphonic_jobs table: provider says which one ran it.
ALTER TABLE podcasts
  ADD COLUMN audio_provider text NOT NULL DEFAULT 'auphonic' CHECK (audio_provider IN ('auphonic', 'local')),
  ADD COLUMN audio_preset text NOT NULL DEFAULT 'voice' CHECK (audio_preset IN ('loudness', 'voice', 'custom')),
  ADD COLUMN audio_options jsonb NOT NULL DEFAULT '{}';

ALTER TABLE auphonic_jobs
  ADD COLUMN provider text NOT NULL DEFAULT 'auphonic' CHECK (provider IN ('auphonic', 'local')),
  ADD COLUMN progress integer,   -- 0-100, local jobs
  ADD COLUMN result jsonb;       -- loudness measured before and after, local jobs
