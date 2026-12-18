-- Transcripts made on this server with whisper.cpp.
-- The model (and thread count) is a site choice; whether to transcribe is a show choice.
ALTER TABLE site_settings
  ADD COLUMN whisper_model text NOT NULL DEFAULT 'base.en',
  ADD COLUMN whisper_threads integer CHECK (whisper_threads BETWEEN 1 AND 64);

ALTER TABLE podcasts
  ADD COLUMN transcribe_auto boolean NOT NULL DEFAULT false,
  ADD COLUMN transcribe_since timestamptz,        -- only audio added after this is transcribed automatically
  ADD COLUMN transcribe_language text;            -- null: the show's language; 'auto': whisper detects it

CREATE TABLE transcript_jobs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  podcast_id  uuid NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
  episode_id  uuid NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  media_id    uuid REFERENCES media_files(id) ON DELETE SET NULL,  -- the audio that was transcribed
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'saving', 'done', 'failed')),
  progress    integer,
  model       text,
  language    text,
  error       text,
  result      jsonb,                                               -- {cues, words, seconds, model, language}
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX transcript_jobs_episode ON transcript_jobs (episode_id, created_at DESC);
CREATE INDEX transcript_jobs_queue ON transcript_jobs (created_at) WHERE status IN ('queued', 'processing', 'saving');
