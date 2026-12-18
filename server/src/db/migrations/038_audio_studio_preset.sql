-- The 'studio' preset (AI noise removal and adaptive leveling) for audio processed on this server.
ALTER TABLE podcasts DROP CONSTRAINT podcasts_audio_preset_check;
ALTER TABLE podcasts ADD CONSTRAINT podcasts_audio_preset_check CHECK (audio_preset IN ('loudness', 'voice', 'studio', 'custom'));
