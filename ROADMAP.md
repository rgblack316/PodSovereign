# Roadmap

What's planned next, roughly in order. For what's already built, see the feature list in the [README](README.md).

Found a bug or want to help? [Open an issue](https://github.com/rgblack316/podsovereign/issues) or send a pull request.

## Audio processing on your own server

Cleaning, leveling and transcribing audio on the server itself, so files never go to an outside service. Built in tiers; each tier ships on its own and depends only on the ones before it. Server size: 4 vCPUs and 8 GB RAM is comfortable for tiers 1 and 2; tier 3 wants more (see below). Details: [docs/audio-processing.md](docs/audio-processing.md).

- [x] **Tier 1: ffmpeg chain.** Presets (Loudness only, Voice clean, Custom), two-pass loudness (-16 LUFS stereo, -19 mono), rumble filter, noise reduction, de-esser, compressor; constant-bitrate MP3 output (64 kbps mono, 128 kbps mono, 128 kbps stereo, 256 kbps stereo); the episode's artwork embedded as the MP3's cover; one job at a time; Reprocess from the kept original; the episode publishes when processing finishes
- [x] **Tier 2: Studio voice.** AI noise removal (RNNoise) and adaptive leveling that follows each speaker without lifting the hiss between words. AI noise removal treats music as noise, so shows with music use Voice clean
- [x] **Tier 3: Transcripts.** whisper.cpp on the server makes SRT, VTT, JSON and TXT files, attached as `podcast:transcript`; model download and choice in Site settings; per-show "transcribe new uploads" and language; a button on each episode. CPU-only, roughly 1 to 3 times real time depending on the model; Small wants about 1 GB of RAM and 4 or more cores (8 vCPUs and 16 GB is comfortable for Medium). Word timestamps for tier 4 come next
- [ ] **Tier 4: Edits that cut.** A shared time map so that when audio is cut, chapters, transcripts and soundbites move with it. Then silence trimming, and filler-word removal ("um", "uh") using word timestamps from tier 3 (optional, per show)
- [ ] **Tier 5: Transcript extras.** AI chapters, show-note drafts and possibly speaker labels built from the show's own transcript (no Auphonic needed), for the podcaster to review before saving
- [ ] **Tier 6: Multitrack.** Several files per episode, per-track cleanup, ducking and mixing. The largest change, since uploads are single-file today
- [ ] **Polish between tiers:** Test on a sample (hear the settings on 30 seconds before running a whole episode), Revert to original (needs the kept original, so not after it is deleted), embed artwork in uploads that skip processing, refresh the cover when artwork changes

## Outside audio and AI services

Optional helpers that use an outside service with its own API key (set in Site settings).
- [x] **Auphonic processing:** per show, send new uploads through the show's Auphonic preset with the episode's title, number, author, podcast name, owner, year, artwork and chapters (from the chapter editor, or let Auphonic create them), and optionally have Auphonic write the show notes; the 128 kbps stereo MP3 and transcripts (SRT, VTT, JSON, TXT) replace the upload, and the episode publishes when processing finishes. See [docs/auphonic.md](docs/auphonic.md)
- [x] **PodChapters and Google Gemini:** AI chapters made only on request from the episode's own transcript, shown in the chapter editor to check before saving; per-show style, count, ad marking and links; choose the provider per show. See [docs/podchapters.md](docs/podchapters.md)
- [ ] **More AI providers** for chapters (they will use the same per-show switch)
- [ ] **Outside transcription** (for example OpenAI Whisper or another service) as an alternative to running whisper on your own server, for servers without the RAM or CPU for tier 3

## Media storage providers

Built: choose where media lives under Site settings → Media storage.
- [x] Cloudflare R2: in production use for John's Creek Studios
- [ ] Backblaze B2, Amazon S3, Wasabi, DigitalOcean Spaces, Bunny Storage and other S3-compatible services: **available but untested with real accounts** (marked "Not yet tested" in Site settings). If you try one and run into trouble, please [open an issue](https://github.com/rgblack316/podsovereign/issues) describing the problem (the Test connection results help) for us to investigate, or submit a pull request with a fix.
- [ ] Optional: copy files to the provider directly from the old host during an import, without staging them on this server first (saves disk space on large imports)

Background: Cloudflare's terms restrict serving video, or a disproportionate amount of large files, through its CDN and Tunnel hostnames on Free, Pro and Business plans ([policy](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/delivering-videos-with-cloudflare/)), and every uncached download through the tunnel uses the home connection's upload bandwidth. That's why media is best served from a storage provider such as R2.

## Podcasting 2.0 tags

Every tag already imports, round-trips and can be edited. Most have their own form; the rest are edited as XML under *More tags and options → Other tags*.
- [x] Forms: people, locations (with OpenStreetMap lookup), value (show and episode; time splits kept), funding, podroll (with feed lookup), update frequency, license, text records, transcripts, chapters
- [ ] `podcast:soundbite`: a form for each episode's highlight clips (start, duration, title)
- [ ] `podcast:image`: artwork in several sizes, generated from the uploaded show and episode art (one artwork for now)
- [ ] `podcast:chat`: manage the live chat link for live shows (imported chat tags are already kept)
- [x] Chapter editor in the dashboard (JSON, Audacity labels or .txt import, chapters read from and written into MP3 ID3 tags)
- [ ] Listed in the Podcasting 2.0 apps directory (the Podcast Index apps list): a pull request is in review, with a link to the source for each supported element

## Live shows

Built: schedule, start and end live shows from the Episodes tab; each change is announced through Podping.
- [ ] Go live and end automatically at the scheduled times (optional, per live show)
- [ ] Turn an ended live show into a regular episode once the recording is uploaded

### Possible future upgrade: built-in streaming server

PodSovereign doesn't stream today. Live shows point at an outside stream (Icecast, YouTube, Twitch and so on). A built-in option could include:
- An audio streaming server (Icecast, or MediaMTX for audio and video), with a stream key for each show
- Starting the stream from an encoder (OBS, Audio Hijack, Butt) sets the live show to **live** automatically, and back to **ended** when it stops
- Recording the stream, then publishing the recording as an episode

**Hosting caveat:** Cloudflare's terms prohibit streaming video through its CDN and Tunnel hostnames on Free, Pro and Business plans, and restrict large-file traffic. A streaming server would need a different path, such as a separate DNS-only subdomain, Cloudflare Stream, or another provider.

## Security and running costs
- [ ] Storage limits per account or per show (usage is shown already: Site settings → Storage used)

## Installs and updates
- [ ] Put the app version in the dashboard's script and stylesheet addresses, so an update shows up at once instead of after the browser's or Cloudflare's cached copy expires (a hard refresh is needed today)
- [ ] Commit a `package-lock.json` so every Docker build uses the same dependency versions
- [ ] Publish a prebuilt app image on GitHub Container Registry, so installs and updates skip the local build (seconds instead of minutes)

## Recently completed
- OP3 Stats: US downloads by market (Nielsen DMA) and by state, from the region and metro codes on OP3's download records (shown once a show has 50 or more US downloads in the range)
- Free up storage: delete the kept originals of processed episodes after a number of days (off by default; site setting with a per-show override, a preview, and Delete now)
- Transcripts made on your own server with whisper (tier 3): SRT, WebVTT, JSON and text files, per-show automatic mode, a model picker with downloads, and a button on each episode
- Audio processing on your own server, tiers 1 and 2: presets (Loudness only, Voice clean, Studio voice, Custom), AI noise removal with RNNoise, adaptive leveling, a choice of four constant-bitrate MP3 outputs, the artwork embedded as the cover, loudness reported before and after
- The dashboard in tabs: episode editor, show details, show settings and site settings each have a tab per section (arrow keys, Home and End work; the page remembers the tab)
- Episodes without their own people carry the show's people in the feed, so every episode lists the hosts; an episode that lists its own people keeps only those
- Podping is sent when a live show is scheduled or rescheduled, as well as when it goes live and ends
- Support for the Podcast Migration Code of Practice: imports refuse a feed that is locked, the feed's owner is emailed when an import starts, no ads or paid placements, no directory submission, and Podping stays off for imported shows until the old host's redirect is confirmed (see the README)
- Processed files keep the upload's exact name (ru053.mp3, ru053.srt, …); new versions replace them in place and are cleared from Cloudflare's cache (Site settings → Cloudflare cache)
- Auphonic processing per show: your preset plus the episode's details, 128 kbps stereo MP3, transcripts (SRT, VTT, JSON, TXT), chapters and show notes from Auphonic if wanted, publish when processing finishes, reprocess from the kept original
- Chapter editor: JSON, Audacity labels or .txt import, chapters read from and written into MP3 ID3 tags, images and hidden markers
- Old feed redirects re-checked weekly after the move, with a warning if one stops working; the status bar drops the redirect light once the move is settled
- Storage used: per show (the show's status bar), and per account and for the whole site (Site settings)
- Website rebuild on feed changes (Cloudflare Pages, Netlify, Vercel, Render, GitHub Actions, custom webhook)
- OP3 Stats tab for shows using the OP3 prefix: daily downloads (30 days, 90 days, a year), countries, apps, per-episode downloads in the Episodes list and editor
- Saved passwords and API keys encrypted in the database; the dashboard font is served from your own server (no Google Fonts)
- Database backups from the admin panel: instant download, scheduled backups by email or to any storage provider, optional encryption
- Forms for value, funding, podroll, update frequency, license and text records; people and locations
- Show page tabs: Overview (hides 7 days after setup), Show details, Episodes (with live shows), Settings, OP3 Stats
- Episode list paging (10, 25, 50 or all)
- Podping through the Podcast Index hub, no key needed
- Show teams (owners, editors, viewers) and account deletion
- Publishing: new shows, new and edited episodes, resumable uploads
- Password reset command
- Docker Compose deployment with one-line install and update scripts
