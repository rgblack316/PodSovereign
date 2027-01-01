# Audio processing on this server

PodSovereign can clean up and level new uploads itself with ffmpeg, as an alternative to Auphonic. Your audio never leaves the server.

Turn it on per show: **Settings → Audio processing → Process new uploads → On this server**.

## Presets

| Preset | What it does |
|---|---|
| Loudness only | Sets the volume to the podcast standard: -16 LUFS for stereo, -19 LUFS for mono, true peak -1 dB. |
| Voice clean | A rumble filter (80 Hz), noise reduction (light), a de-esser, a gentle compressor, then the loudness step. |
| Studio voice | Like Voice clean, but noise is removed by an AI model (RNNoise) and levels follow each speaker (adaptive leveling). Best for room noise, hiss, fans and shows where one voice is quieter than another. |
| Custom | Your own loudness target (-30 to -10 LUFS, or "auto"), noise reduction (off, light, strong, AI), leveling (off, gentle, strong, adaptive), rumble filter, de-esser. |

### The two Studio voice steps

- **AI noise reduction keeps speech and treats music as noise.** Intros, outros and music beds are reduced, and a file that is only a tone or music can come out silent (the job then fails with a message suggesting Voice clean). Use Voice clean for shows with music, or process the speech before adding music.
- **AI noise reduction** uses the RNNoise "beguiling-drafter" model (voice against recording noise) through ffmpeg's `arnndn` filter. The model file ships with the app (`server/src/audio/models/`, see its NOTICE). Light and Strong use an FFT filter and are gentler on odd sounds but remove less.
- **Adaptive leveling** is a quick leveler that ignores anything below about -50 dB (so pauses aren't lifted), a mild gate that tucks pauses down by up to 12 dB, then a light compressor. The older Gentle and Strong levelers lift whatever is quiet, hiss included.

On a generated test recording (a loud and a quiet speaker over hiss and hum), measured on the finished MP3: the loud-to-quiet gap went from 13 dB to 4 dB with Studio voice (12 dB with Voice clean), and the quiet speaker sat about 44 dB above the noise between words, against 12 dB with Voice clean. The test uses synthetic speech, so listen to your own episode before relying on it: try Studio voice on one episode and use Reprocess to compare.

Not included: silence trimming (it moves chapter and transcript times) and multitrack ducking (the app doesn't take multitrack uploads).

Loudness is normalised in two passes (EBU R128): the first measures, the second applies a linear gain so dynamics aren't squashed. Mono output is leveled to -19 LUFS and stereo to -16 ("auto"), measured after the mono or stereo conversion.

## Output

Each show picks one constant-bitrate MP3 (44.1 kHz) for every preset:

| Output | Good for |
|---|---|
| 64 kbps mono | Single-voice speech; smallest files |
| 128 kbps mono | Speech with a little more headroom |
| 128 kbps stereo | The standard (default) |
| 256 kbps stereo | Shows with a lot of music |

Embedded text tags are kept.

## Artwork

The episode's artwork (or the show's, when the episode has none) is embedded in the MP3 as its front cover, shrunk to at most 1400 px and stored as a JPEG. It is only used when the image is stored on this site. If the picture can't be read, the audio is still processed and the MP3 has no cover. Writing chapters into the MP3 later keeps the cover.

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

## Transcripts (whisper)

whisper.cpp turns speech into text on this server. Nothing about the audio is sent out; the one download is the model file.

- **Site settings → Audio processing → Transcripts (whisper):** download a model, choose the one in use, set the thread count. Models are kept in the data folder (`/data/whisper`).
- **Per show** (Settings → Audio processing → Transcripts on this server): make a transcript for each new upload, and the language (empty uses the show's language; `auto` lets whisper detect it). Turning it on applies to audio added from then on. If the show also cleans up audio on this server, the transcript waits for that to finish.
- **Per episode** (Transcripts section): *Make a transcript on this server*, or *Make it again*.
- Each run stores `<name>.srt`, `.vtt`, `.json` and `.txt` next to the episode's audio name and lists them as `podcast:transcript` (the captions types marked `rel="captions"`). Transcripts added by hand in other formats (an HTML page, say) are kept. Making one again replaces the four files at the same addresses.
- Sound notes such as `[BLANK_AUDIO]` and `(music)` are dropped. English-only models always use English.
- A failed job says why (model not downloaded, no speech found, file unreadable) and can be tried again. Jobs run one at a time, taking turns with audio processing; a restart queues an interrupted job again.

| Model | File | Good for |
| --- | --- | --- |
| Tiny / Base | 75 / 142 MB | Quick drafts, clear speech |
| Small | 466 MB | A good default for English or other languages; roughly 2 to 3 times real time on 4 cores |
| Medium (English) | 1.5 GB | Best English accuracy; wants about 8 cores |
| Large turbo | 574 MB (quantized) | Other languages |

whisper-cli is built into the Docker image from whisper.cpp (the first Update after this release takes a few extra minutes to build it). The model download needs the server to reach huggingface.co. Accuracy depends on the audio and model; check names and terms in the text before relying on it.

## Freeing storage

When audio is processed, the original upload is kept so Reprocess can start from it. Those originals are usually the biggest files in the bucket, so they can be deleted automatically after a while.

- **Site settings → Media storage → Free up space:** delete originals of processed episodes after 7, 30, 90, 180 or 365 days. **Off by default.** The panel shows what would go right now, and a *Delete them now* button.
- **Per show** (Settings → Audio processing → Originals of processed episodes): use the site setting, keep this show's originals forever, or choose its own number of days.
- The clock starts when processing finished. The check runs every hour and skips an episode that is being processed, and never touches a file that is still an episode's audio, artwork, transcript or chapters file. It doesn't run while media is being moved between storages.
- After an original is deleted, that episode can't be reprocessed (the editor says so) and a "Revert to original" or re-edit would have nothing to start from. Upload the audio again to process it.
- Uploads nobody used (never saved into an episode or the show) are removed after 2 days by the hourly cleanup that already existed; the preview only counts them.
