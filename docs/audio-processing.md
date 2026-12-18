# Audio processing on this server

PodSovereign can clean up and level new uploads itself with ffmpeg, as an alternative to Auphonic. Your audio never leaves the server.

Turn it on per show: **Settings → Audio processing → Process new uploads → On this server**.

## Presets

| Preset | What it does |
|---|---|
| Loudness only | Sets the volume to the podcast standard: -16 LUFS for stereo, -19 LUFS for mono, true peak -1 dB. |
| Voice clean | A rumble filter (80 Hz), noise reduction (light), a de-esser, a gentle compressor, then the loudness step. |
| Custom | Your own loudness target (-30 to -10 LUFS, or "auto"), noise reduction (off, light, strong), leveling (off, gentle, strong), rumble filter, de-esser. |

Loudness is normalised in two passes (EBU R128): the first measures, the second applies a linear gain so dynamics aren't squashed. The result is a 128 kbps stereo (96 kbps mono) MP3 at 44.1 kHz. Embedded tags are kept. Cover art embedded in the MP3 is not.

## How it works

- Uploading audio to an episode (with processing on) queues a job. Jobs run one at a time, oldest first.
- The processed file takes the upload's exact name (`ru053.mp3`). The original is kept and shown nowhere in the feed.
- The episode publishes when processing finishes, if Publish was chosen. The feed cache is cleared and the old address is cleared from Cloudflare.
- **Reprocess** on an episode runs the kept original again with the show's current settings.
- Nothing is cut, so chapters and transcripts stay in time. Chapters are written back into the new MP3.
- If the app restarts mid-job, the job starts again.
- Silent audio, or a file ffmpeg can't read, fails with a message and leaves the episode as it was.

## Requirements

ffmpeg is in the Docker image. Site settings → Audio processing shows whether it is found. A 4-core, 8 GB server is comfortable; an hour of audio takes about a minute or two.
