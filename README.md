# PodSovereign

**Your podcast. Your platform. Your rules.**

Self-hosted podcast hosting. Import an existing podcast's RSS feed, or start a new show, and serve it from your own server with full iTunes and Podcasting 2.0 tag support. Each podcaster has their own login and sees only their own shows and the shows they've been added to.

Clone it and run your own: the site's name, logo, favicon and web address are all set from the admin panel.

## Features

**Moving a show here**
- Import from any RSS feed, with ownership verification (a `podcast:txt` tag or a code emailed to the feed's owner; admins can skip it); the feed's owner is emailed when an import starts
- Every file is copied: audio, video, artwork, transcripts, chapters, people images, and images inside show notes and chapter files
- Lossless: every tag round-trips, including ones the app doesn't know
- A move checklist: media copied, a check that the old host's 301 redirect is in place, then Podping

**Publishing**
- Start new shows; publish, schedule or draft episodes; edit any episode, imported or new. A date that has already passed is fine: an old episode moved to drafts can be published again with its original date
- Resumable uploads for audio, video, artwork, transcripts and chapters (large files are fine, even through Cloudflare Tunnel); episode audio keeps your exact file name (ru053.mp3)
- Episode length and artwork size read from the files; an Apple Podcasts / Spotify readiness checklist
- Forms for Podcasting 2.0 tags: people (the show’s people appear on every episode unless the episode sets its own), locations (with map lookup), value for value (Lightning splits, per show or episode), support links, recommended shows (podroll), schedule, license, text records. Anything else is editable as XML
- Live shows (`podcast:liveItem`): schedule, go live, end; Podping is sent when a show is scheduled or rescheduled, when it goes live and when it ends
- Stats prefixes (OP3, Podtrac, Podscribe, Magellan AI, Blubrry, custom), detected on import
- OP3 Stats tab for shows using the OP3 prefix: all-time downloads (from the show's whole OP3 history, re-read weekly, and the last two weeks on every sync, to pick up OP3's late records and corrections), daily downloads over 30 days, 90 days or a year, countries, US markets (Nielsen DMA) and states, apps, and per-episode downloads (also in the Episodes list and editor). Add an OP3 API token under Site settings. Numbers are fetched from OP3 every 6 hours and saved, so the tab opens instantly.
- Show details in tabs (artwork, about, people, locations, value, support links, recommended shows, schedule and license, more)
- Show settings in tabs (Podping, website rebuild, audio processing, AI chapters, stats prefixes, team, feed, delete)
- Site settings in tabs (name and logo, web address, software updates, media storage, storage used, ownership verification, backups, OP3, audio processing, Auphonic, PodChapters, Gemini, Podlove chapters, Cloudflare, sign-ups)
- Episode editor in tabs (audio and details, people, locations, value and support, transcripts and chapters, more)
- Chapter editor for each episode: times, titles, links, images and hidden markers, set by ear with a built-in player; import a chapters file (JSON, Audacity labels, or Auphonic-style .txt), read chapters from an MP3's ID3 tags, and write them back into the MP3 for Apple Podcasts and other apps; saved chapters are also added to the feed as Podlove Simple Chapters (`<psc:chapters>`) for apps that read those (a one-time catch-up under Site settings adds them to episodes saved earlier)
- AI chapters, on request: made from the episode's own transcript (Auphonic's, so only the chapters are paid for) and shown in the chapter editor to check before saving. Choose per show between **PodChapters** and **Google Gemini** (one provider per request); set title style, chapter count, ad marking and links. Add the PodChapters key and/or a Gemini API key and model under Site settings. More providers are planned and will use the same switch
- Audio processing on your own server, per show: new uploads are cleaned and leveled with ffmpeg and never leave your machine. Choose **Loudness only** (-16 LUFS stereo, -19 mono), **Voice clean** (rumble filter, noise reduction, de-esser, compressor, then loudness), **Studio voice** (AI noise removal with the bundled RNNoise model, plus adaptive leveling that follows each speaker) or **Custom**, and the MP3 output (64 kbps mono, 128 kbps mono, 128 kbps stereo or 256 kbps stereo). The episode's artwork (or the show's) is embedded in the MP3 as its cover. Nothing is cut, so chapters and transcripts stay in time. The original is kept, the episode publishes when processing finishes, and Reprocess works any time. Jobs run one at a time. Turn it on under the show's Settings → Audio processing; details in [docs/audio-processing.md](docs/audio-processing.md)
- Free up storage: the original upload kept after audio is processed can be deleted automatically after 7 to 365 days (off by default, per-show override, with a preview of what would go). Episodes whose original is deleted can't be reprocessed
- Transcripts made on your own server with whisper.cpp: download a model in Site settings, then make a transcript for a single episode or let a show transcribe each new upload. SRT, WebVTT, JSON and text files are stored with the episode and listed as `podcast:transcript`. The audio never leaves your machine; only the model file is downloaded. See [docs/audio-processing.md](docs/audio-processing.md)
- Auphonic processing, per show: new uploads go through your Auphonic preset with the episode's title, number, author, podcast name, owner, year, artwork and chapters filled in; chapters can come from the chapter editor or from Auphonic, and Auphonic can write the show notes; the processed 128 kbps stereo MP3 and transcripts (SRT, VTT, JSON, TXT) are stored with the episode, which publishes when processing finishes. Processed files keep your upload's exact name (ru053.mp3); a new version replaces the file and is cleared from Cloudflare's cache. Reprocess any time from the kept original. Add an Auphonic API key under Site settings, then turn it on under the show's Settings → Audio processing
- Podping through the Podcast Index hub (no key needed), with a switch per show
- Website rebuilds: when a show's feed changes (new episode, edit, removal, a scheduled episode going live), call its site's build hook: Cloudflare Pages, Netlify, Vercel, Render, GitHub Actions or a custom webhook. Several quick changes make one rebuild; failures are retried. Set it up under the show's Settings → Website rebuild.

**Running it**
- Audio processing needs more than the basics: 4 vCPUs and 8 GB RAM is comfortable for cleaning and leveling (2 vCPUs and 4 GB works, with slower jobs). Transcripts want more: 4 or more cores, and 16 GB if you use the Medium model. ffmpeg and whisper are in the Docker image (the first update after this release takes a few extra minutes to build whisper); Site settings → Audio processing shows whether each is found
- Show teams: owner, editors and viewers; hand ownership over
- Admin panel: site name, logo, favicon, web and media address (links rewritten and old addresses redirected), sign-ups, email (Resend or SMTP), people and administrators
- Media on this server or a storage provider: Cloudflare R2 is in production use; Backblaze B2, Amazon S3, Wasabi, DigitalOcean Spaces, Bunny and other S3-compatible services are available but untested (see [Reporting problems](#reporting-problems))
- Database backups from the admin panel: download one right away, or send them automatically (daily or weekly) by email and/or to any of the storage providers (R2, B2, S3, Wasabi, Spaces, Bunny or other S3-compatible), optionally encrypted
- Docker Compose, a one-line installer, an update script with automatic database backups, and an optional Cloudflare Tunnel container

Built with Node.js 22 and PostgreSQL 16; the dashboard is plain JavaScript with no build step.

PodSovereign was called FeedHost early on. A few internal names still use `feedhost` (the Docker project, the database, and the `FEEDHOST_*` settings in `.env`) so existing installs keep working through updates; leave them as they are.

## Podcast Migration Code of Practice

PodSovereign supports James Cridland's [Podcast Migration Code of Practice](https://podnews.net/article/migration-code-of-practice):

1. **Respects the lock.** A feed with `<podcast:locked>yes</podcast:locked>` can't be imported until its owner unlocks it.
2. **Supports the lock.** Every show has a lock setting and lock owner, written into its feed.
3. **Tells the original owner.** The feed's owner address is emailed when an import starts (once email is set up under Site settings).
4. **No monetisation.** PodSovereign inserts no ads and has no paid placements, so nothing is monetised before the redirect.
5. **No one-click directory distribution.** It never submits shows to Apple Podcasts, Spotify or other directories. Podping is off for imported shows, and the move checklist checks the old host's 301 redirect before you turn it on.

## Install

On a fresh Ubuntu Server (22.04 or newer) or Debian machine, paste this into the terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/rgblack316/podsovereign/main/install.sh | sudo bash
```

It installs Docker if needed, downloads PodSovereign to `/opt/podsovereign`, asks for your web address, port and (optionally) a Cloudflare Tunnel token, generates a database password and starts everything. Then open the site and create the first account; it becomes the admin.

For an unattended install, give the answers up front:

```bash
curl -fsSL https://raw.githubusercontent.com/rgblack316/podsovereign/main/install.sh \
  | sudo PODSOVEREIGN_NONINTERACTIVE=1 PODSOVEREIGN_URL=https://podcasts.example.com PODSOVEREIGN_TUNNEL_TOKEN=eyJ... bash
```

## Update

Installs from before the rename to PodSovereign live in `/opt/feedhost` instead of `/opt/podsovereign`; use that folder in the commands below. Everything else is the same, and updating keeps all your shows and settings.

```bash
cd /opt/podsovereign && sudo ./update.sh
```

It shows what's new, backs up the database to `backups/` (the last 10 are kept), downloads the new version, rebuilds and restarts. Database changes apply automatically on start. `upgrade.sh` does the same thing. Options: `--check` (only show what's new), `--yes` (don't ask), `--no-backup`, `--force` (rebuild even if nothing changed). If the app doesn't come back, the script prints the exact commands to return to the previous version.

**From the dashboard:** Site settings → Software updates shows whether newer changes are on GitHub, lists what they are, and has an **Update now** button that runs the same `update.sh` (database backup included). The app can't rebuild its own container, so a small service on the server, `podsovereign-updater`, does the work: the button leaves a request in `data/control/`, the service runs `update.sh` and writes progress back for the page to show (the log is `data/control/upgrade.log`). The installer and `update.sh` set the service up. If the page says it isn't running (an install that predates this feature), run this once on the server:

```bash
cd /opt/podsovereign && sudo ./install-updater.sh
```

## Backups and restore

A backup is the database: shows, episodes, tags, accounts and settings. Media files aren't in it; they stay in your media storage (`/opt/podsovereign/data` when stored on this server, or your storage bucket).

**From the admin panel** (Site settings → Backups):
- **Download a backup now** builds a fresh one and saves it to your computer.
- **Automatic backups** run daily or weekly at the time and time zone you pick, and go to email (every administrator, or one address you choose; up to 18 MB), to a bucket at any of the same storage providers offered for media (the newest 14 are kept by default), or both. Use a separate, private bucket from your media; backups are never uploaded as public files. **Test connection** checks the bucket before you save, and **Send a backup now** sends one right away. Recent results show under the settings.
- **Encryption:** set a passphrase (at least 12 characters) and emailed and uploaded backups are encrypted; downloads can be too. Keep the passphrase somewhere safe: without it, an encrypted backup can't be restored.

Backup files are named `podsovereign-db-<date>-<time>.sql.gz` (UTC), plus `.enc` when encrypted.

**From the server:** `update.sh` saves one to `backups/` before every update. To make one by hand:
`cd /opt/podsovereign && sudo docker compose exec -T db pg_dump -U feedhost -d feedhost --clean --if-exists | gzip > backups/manual.sql.gz`

**Restore** (this replaces what's in the database now):
1. If the backup is encrypted, decrypt it first (it asks for the passphrase):
   `openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -in podsovereign-db-….sql.gz.enc -out backup.sql.gz`
2. Copy the `.sql.gz` to the server, then:
   `cd /opt/podsovereign && gunzip -c backup.sql.gz | sudo docker compose exec -T db psql -U feedhost -d feedhost`
3. `sudo docker compose restart app`

Keep copies of `/opt/podsovereign/.env` (the database password and settings) and `/opt/podsovereign/data/secret.key` too.

**Saved passwords and API keys** (storage keys, the SMTP password, the Resend key, the backup passphrase) are encrypted in the database with the key in `data/secret.key`, which the app creates on first start. A database backup on its own can't reveal them. To restore onto another server, copy `secret.key` into its `data/` folder before starting the app; without it everything else restores, but you'll need to enter those keys again in Site settings. (Advanced: set `SECRET_KEY` in `.env` to keep the key there instead; it must stay the same once set.)

## Day to day (in `/opt/podsovereign`)

| | |
|---|---|
| Follow the log | `sudo docker compose logs -f app` |
| Restart | `sudo docker compose restart app` |
| Stop / start | `sudo docker compose down` / `sudo docker compose up -d` |
| Status | `sudo docker compose ps` |
| Reset a forgotten password | `sudo docker compose exec app node --import tsx src/cli/reset-password.ts [email]` |

The app listens only on `127.0.0.1` (port 8080 by default). A Cloudflare Tunnel (run by Docker when you give a token, or installed separately) or any reverse proxy on the same machine makes it public.

## Forgot a password

Passwords are stored as one-way hashes, so they can't be looked up, only replaced. On the server:

```bash
cd /opt/podsovereign && sudo docker compose exec app node --import tsx src/cli/reset-password.ts
```

With no email it resets the only admin account (with more than one, it lists the accounts so you can name one). It prints a new random password and signs that account out everywhere. Sign in with it, then choose your own under **Account**.

## Addresses

Each show's feed is at `https://<your web address>/<show>/feed.xml`, with its media under `/<show>/media/` (or at your storage provider's address). For example, `https://podcasts.johnscreekstudios.com/<show>/feed.xml`, served through a Cloudflare Tunnel with media on Cloudflare R2.

The first install builds the app image on your server, downloading Node.js and npm packages at that point.

## More

- [`server/README.md`](server/README.md): settings, the Cloudflare Tunnel guide, media storage providers, publishing, Podping, the API and how it all works
- [`docs/audio-processing.md`](docs/audio-processing.md): audio processing and transcripts on your own server: presets, outputs, artwork, Studio voice, whisper models
- [`docs/auphonic.md`](docs/auphonic.md): how Auphonic processing works and which episode fields are sent
- [`docs/podchapters.md`](docs/podchapters.md): AI chapters on request with PodChapters or Google Gemini
- [`ROADMAP.md`](ROADMAP.md): what's planned next. Next up: edits that cut (silence and filler words, with chapters and transcripts moving to match), transcript-based extras, and multitrack

## Reporting problems

Found a bug, or tried a storage provider that doesn't work? Please [open an issue](https://github.com/rgblack316/podsovereign/issues) describing what happened, or send a pull request with a fix.

## License

Copyright (C) 2026 Randall Black

PodSovereign is free software: you can redistribute it and/or modify it under the terms of the [GNU Affero General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

In short: you can use, change and share it freely. If you run a modified version as a service for other people, you must offer them the source code of your version under the same license. The dashboard links to the source for this reason.

The dashboard font, Atkinson Hyperlegible Next, is under the SIL Open Font License (`server/web/ATKINSON-OFL.txt`).
