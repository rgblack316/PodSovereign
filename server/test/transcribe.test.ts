import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ffmpegStatus } from '../src/audio/local.js';
import type { Db } from '../src/db/db.js';
import { createApp } from '../src/http/app.js';
import { startTranscriptWorker } from '../src/transcribe/jobs.js';
import { cleanSrt, whisperLanguage } from '../src/transcribe/whisper.js';
import { setupDb, tempDir, testConfig } from './support/env.js';

const HAVE_FFMPEG = (await ffmpegStatus()).ok;
const opts = { skip: HAVE_FFMPEG ? false : 'ffmpeg isn’t installed here' };

// A stand-in for whisper-cli: reads its arguments like the real one, prints progress, writes an SRT.
const FAKE = `#!/bin/sh
case "$1" in --help) echo "usage: whisper-cli [options] file0 file1 ..."; exit 0;; esac
while [ $# -gt 0 ]; do
  case "$1" in -of) OF="$2"; shift;; -l) LANG_="$2"; shift;; -m) M="$2"; shift;; esac
  shift
done
[ -f "$M" ] || { echo "no model" >&2; exit 2; }
echo "whisper_print_progress_callback: progress = 30%" >&2
[ "$LANG_" = auto ] && echo "whisper_full_with_state: auto-detected language: es (p = 0.97)" >&2
echo "whisper_print_progress_callback: progress = 100%" >&2
printf '1\\n00:00:00,000 --> 00:00:02,500\\n [BLANK_AUDIO]\\n\\n2\\n00:00:02,500 --> 00:00:05,000\\n Welcome to the show.\\n\\n3\\n00:00:05,000 --> 00:00:08,000\\n  Today: tomatoes. (music)\\n\\n4\\n00:00:08,000 --> 00:00:09,000\\n (music)\\n' > "$OF.srt"
`;

let db: Db;
let server: http.Server;
let modelServer: http.Server;
let base: string;
let worker: { stop: () => void };
let config: ReturnType<typeof testConfig>;
let show: string;
let cookie = '';
let mediaDir: string;

async function req(method: string, p: string, body?: unknown) {
  const raw = body instanceof Buffer;
  const res = await fetch(base + p, {
    method,
    headers: { ...(method !== 'GET' ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: method === 'GET' || method === 'DELETE' ? undefined : raw ? new Uint8Array(body as Buffer) : JSON.stringify(body ?? {}),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, text };
}
async function upload(filename: string, body: Buffer) {
  const r = await req('POST', `/api/podcasts/${show}/uploads`, { filename, size: body.length });
  const id = r.json.upload.id;
  await req('PUT', `/api/podcasts/${show}/uploads/${id}?offset=0`, body);
  return (await req('POST', `/api/podcasts/${show}/uploads/${id}/complete`)).json.media;
}
const waitFor = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 400; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timed out'); };
const disk = (url: string) => path.join(mediaDir, new URL(url).pathname);
const job = async (ep: string) => (await req('GET', `/api/podcasts/${show}/episodes/${ep}/transcription`)).json.job;
async function speech(seconds = 3) {
  const f = path.join(await tempDir('tr-audio'), 'a.mp3');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=220:d=${seconds}`, '-c:a', 'libmp3lame', '-b:a', '64k', f]);
  return readFile(f);
}
async function episode(title: string, file: string, n: number) {
  const m = await upload(file, await speech());
  const r = await req('POST', `/api/podcasts/${show}/episodes`, { title, episode: n, status: 'published', enclosure: { mediaId: m.id } });
  assert.equal(r.status, 201, r.text);
  return r.json.episode.id as string;
}

before(async () => {
  const dir = await tempDir('fake-whisper');
  const bin = path.join(dir, 'whisper-cli');
  await writeFile(bin, FAKE);
  await chmod(bin, 0o755);
  process.env.WHISPER_BIN = bin;
  process.env.WHISPER_DIR = path.join(dir, 'models');
  await mkdir(process.env.WHISPER_DIR, { recursive: true });
  await writeFile(path.join(process.env.WHISPER_DIR, 'ggml-base.en.bin'), Buffer.alloc(20000, 1)); // installed already
  await writeFile(path.join(process.env.WHISPER_DIR, 'ggml-base.bin'), Buffer.alloc(20000, 1));
  modelServer = http.createServer((q, s) => {
    if (q.url?.endsWith('/ggml-tiny.en.bin')) { s.writeHead(200, { 'Content-Length': 20000 }); s.end(Buffer.alloc(20000, 1)); } else { s.writeHead(404); s.end(); }
  });
  await new Promise<void>((r) => modelServer.listen(0, '127.0.0.1', r));
  process.env.WHISPER_MODEL_URL = `http://127.0.0.1:${(modelServer.address() as AddressInfo).port}`;

  db = await setupDb('podsovereign_transcribe_test');
  mediaDir = await tempDir('transcribe-media');
  config = testConfig({ mediaDir, publicBaseUrl: 'http://feeds.mine.test', mediaBaseUrl: 'http://feeds.mine.test' });
  server = http.createServer(createApp({ db, config }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  worker = startTranscriptWorker({ db, config }, 100);
  await req('POST', '/api/auth/register', { email: 'randy@example.com', password: 'correct horse battery' });
  show = (await req('POST', '/api/podcasts', { title: 'Garden Talk', slug: 'garden-talk' })).json.podcast.id;
  await req('PUT', `/api/podcasts/${show}/details`, { author: 'Johns Creek Studios', ownerName: 'Randy Black', language: 'en-us', link: 'https://gardentalk.example.com' });
});
after(async () => {
  worker.stop();
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => modelServer.close(() => r()));
  await db.close();
});

test('language codes and whisper’s sound notes are cleaned up', () => {
  assert.equal(whisperLanguage('en-US'), 'en');
  assert.equal(whisperLanguage('pt_BR'), 'pt');
  assert.equal(whisperLanguage(null), 'auto');
  assert.equal(whisperLanguage('auto'), 'auto');
  const c = cleanSrt('1\n00:00:00,000 --> 00:00:01,000\n [BLANK_AUDIO]\n\n2\n00:00:01,000 --> 00:00:02,000\n  Hello   there \n\n3\n00:00:02,000 --> 00:00:03,000\n(music)\n');
  assert.equal(c.cues, 1);
  assert.equal(c.words, 2);
  assert.equal(c.srt, '1\n00:00:01,000 --> 00:00:02,000\nHello there\n');
  assert.equal(cleanSrt('').cues, 0);
});

test('site settings: models list, download, choose, delete', async () => {
  let r = await req('GET', '/api/admin/site/transcription');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.whisper.ok, true);
  assert.equal(r.json.settings.model, 'base.en');
  assert.ok(r.json.models.length >= 6);
  assert.deepEqual(r.json.models.filter((m: any) => m.installedBytes).map((m: any) => m.id), ['base.en', 'base']);
  assert.equal((await req('PUT', '/api/admin/site/transcription', { model: 'huge' })).status, 400);
  assert.equal((await req('PUT', '/api/admin/site/transcription', { threads: 0 })).status, 400);
  assert.equal((await req('POST', '/api/admin/site/transcription/download', { model: 'nope' })).status, 400);
  assert.equal((await req('POST', '/api/admin/site/transcription/download', { model: 'tiny.en' })).status, 200);
  await waitFor(async () => (await req('GET', '/api/admin/site/transcription')).json.models.find((m: any) => m.id === 'tiny.en').installedBytes === 20000);
  assert.equal((await req('DELETE', '/api/admin/site/transcription/models/tiny.en')).json.models.find((m: any) => m.id === 'tiny.en').installedBytes, null);
  r = await req('PUT', '/api/admin/site/transcription', { model: 'base.en', threads: 2 });
  assert.equal(r.json.settings.threads, 2);
  // a model that can't be fetched reports why
  await req('POST', '/api/admin/site/transcription/download', { model: 'tiny' });
  await waitFor(async () => !!(await req('GET', '/api/admin/site/transcription')).json.downloads.find((d: any) => d.model === 'tiny')?.error);
  assert.match((await req('GET', '/api/admin/site/transcription')).json.downloads.find((d: any) => d.model === 'tiny').error, /HTTP 404/);
});

test('an episode’s transcript is made on this server and listed in the feed in four formats', opts, async () => {
  const ep = await episode('Tomatoes', 'gt001.mp3', 1);
  const q = await req('POST', `/api/podcasts/${show}/episodes/${ep}/transcription`, {});
  assert.equal(q.status, 200, q.text);
  assert.equal((await req('POST', `/api/podcasts/${show}/episodes/${ep}/transcription`, {})).status, q.json.job.active ? 409 : 200);
  await waitFor(async () => ['done', 'failed'].includes((await job(ep)).status));
  const j = await job(ep);
  assert.equal(j.status, 'done', j.error);
  assert.equal(j.result.cues, 2, 'sound notes are dropped');
  assert.equal(j.result.model, 'base.en');
  const e = (await req('GET', `/api/podcasts/${show}/episodes/${ep}`)).json.episode;
  assert.deepEqual(e.transcripts.map((t: any) => t.type).sort(), ['application/json', 'application/x-subrip', 'text/plain', 'text/vtt']);
  assert.ok(e.transcripts.every((t: any) => /\/garden-talk\/media\/transcripts\/gt001\.(srt|vtt|json|txt)$/.test(t.url)), 'named after the audio');
  assert.ok(e.transcripts.every((t: any) => t.language === 'en-us'), 'the show’s language is tagged');
  const srt = e.transcripts.find((t: any) => t.type === 'application/x-subrip');
  assert.equal(srt.rel, 'captions');
  assert.equal(await readFile(disk(srt.url), 'utf8'), '1\n00:00:02,500 --> 00:00:05,000\nWelcome to the show.\n\n2\n00:00:05,000 --> 00:00:08,000\nToday: tomatoes. (music)\n');
  const vtt = await readFile(disk(e.transcripts.find((t: any) => t.type === 'text/vtt').url), 'utf8');
  assert.match(vtt, /^WEBVTT\n\n00:00:02\.500 --> 00:00:05\.000\nWelcome to the show\./);
  const json = JSON.parse(await readFile(disk(e.transcripts.find((t: any) => t.type === 'application/json').url), 'utf8'));
  assert.equal(json.segments[0].body, 'Welcome to the show.');
  assert.equal(json.segments[0].startTime, 2.5);
  const feed = await (await fetch(`${base}/garden-talk/feed.xml`)).text();
  assert.match(feed, /<podcast:transcript [^>]*type="text\/vtt"/);
  assert.match(feed, /<podcast:transcript [^>]*rel="captions"/);
});

test('a transcript added by hand in another format is kept; making one again replaces ours in place', opts, async () => {
  const ep = await episode('Peppers', 'gt002.mp3', 2);
  const html = await upload('peppers.html', Buffer.from('<p>Peppers</p>'));
  const put = await req('PATCH', `/api/podcasts/${show}/episodes/${ep}`, { transcripts: [{ mediaId: html.id, type: 'text/html' }] });
  assert.equal(put.status, 200, put.text);
  await req('POST', `/api/podcasts/${show}/episodes/${ep}/transcription`, {});
  await waitFor(async () => (await job(ep)).status === 'done');
  let e = (await req('GET', `/api/podcasts/${show}/episodes/${ep}`)).json.episode;
  assert.equal(e.transcripts.length, 5);
  assert.ok(e.transcripts.some((t: any) => t.type === 'text/html'));
  const before = e.transcripts.map((t: any) => t.url).sort();
  await req('PUT', '/api/admin/site/transcription', { model: 'base' }); // any language: whisper can detect it
  await req('POST', `/api/podcasts/${show}/episodes/${ep}/transcription`, { language: 'auto' });
  await waitFor(async () => (await job(ep)).status === 'done' && (await job(ep)).language === 'es');
  e = (await req('GET', `/api/podcasts/${show}/episodes/${ep}`)).json.episode;
  assert.deepEqual(e.transcripts.map((t: any) => t.url).sort(), before, 'same addresses, so apps and CDNs see an update, not new files');
  assert.ok(e.transcripts.filter((t: any) => t.type !== 'text/html').every((t: any) => t.language === 'es'), 'the language whisper detected');
  await req('PUT', '/api/admin/site/transcription', { model: 'base.en' });
});

test('a missing model or no speech fails with a plain message', opts, async () => {
  await req('PUT', '/api/admin/site/transcription', { model: 'small.en' });
  const ep = await episode('Beans', 'gt003.mp3', 3);
  await req('POST', `/api/podcasts/${show}/episodes/${ep}/transcription`, {});
  await waitFor(async () => (await job(ep)).status === 'failed');
  assert.match((await job(ep)).error, /isn’t downloaded yet/);
  await req('PUT', '/api/admin/site/transcription', { model: 'base.en' });
  assert.equal((await req('POST', `/api/podcasts/${show}/episodes/${ep}/transcription`, {})).status, 200, 'a failed job can be tried again');
  await waitFor(async () => (await job(ep)).status === 'done');
  assert.equal((await req('POST', `/api/podcasts/${show}/episodes/nope/transcription`, {})).status, 400);
});

test('show setting: new audio is transcribed on its own, older audio is left alone', opts, async () => {
  const old = await episode('Old one', 'gt004.mp3', 4);
  assert.equal((await req('PUT', `/api/podcasts/${show}/transcription`, { auto: 'maybe', language: '!!' })).status, 400);
  const r = await req('PUT', `/api/podcasts/${show}/transcription`, { auto: true });
  assert.equal(r.json.settings.auto, true);
  await new Promise((r2) => setTimeout(r2, 20));
  const fresh = await episode('New one', 'gt005.mp3', 5);
  await waitFor(async () => (await job(fresh))?.status === 'done');
  assert.equal(await job(old), null, 'audio from before it was turned on');
  assert.equal((await req('GET', `/api/podcasts/${show}/episodes/${fresh}`)).json.episode.transcripts.length, 4);
  await new Promise((r2) => setTimeout(r2, 600));
  assert.equal((await job(fresh)).status, 'done');
  const n = Number((await db.query(`SELECT count(*)::int AS n FROM transcript_jobs WHERE episode_id = $1`, [fresh])).rows[0]!.n);
  assert.equal(n, 1, 'one job per file');
});
