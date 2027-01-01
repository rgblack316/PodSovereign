import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startLocalAudioWorker } from '../src/audio/jobs.js';
import { ffmpegStatus } from '../src/audio/local.js';
import type { Db } from '../src/db/db.js';
import { createApp } from '../src/http/app.js';
import { cleanupOriginals } from '../src/media/cleanup.js';
import { cleanupUploads } from '../src/media/uploads.js';
import { setupDb, tempDir, testConfig } from './support/env.js';

const opts = { skip: (await ffmpegStatus()).ok ? false : 'ffmpeg isn’t installed here' };

let db: Db;
let server: http.Server;
let base: string;
let mediaDir: string;
let worker: { stop: () => void };
let config: ReturnType<typeof testConfig>;
let show: string;
let cookie = '';

async function req(method: string, p: string, body?: unknown) {
  const raw = body instanceof Buffer;
  const res = await fetch(base + p, {
    method,
    headers: { ...(method !== 'GET' ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: method === 'GET' ? undefined : raw ? new Uint8Array(body as Buffer) : JSON.stringify(body ?? {}),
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
async function tone() {
  const f = path.join(await tempDir('cl-tone'), 'a.mp3');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=220:d=3,volume=0.05', '-c:a', 'libmp3lame', '-b:a', '64k', f]);
  return readFile(f);
}
/** A processed episode: the upload is kept as the original. */
async function processed(name: string, n: number) {
  const original = await upload(name, await tone());
  const episode = (await req('POST', `/api/podcasts/${show}/episodes`, { title: `Episode ${n}`, episode: n, status: 'draft' })).json.episode.id as string;
  assert.equal((await req('POST', `/api/podcasts/${show}/episodes/${episode}/process`, { mediaId: original.id })).status, 200);
  await waitFor(async () => ['done', 'failed'].includes((await req('GET', `/api/podcasts/${show}/episodes/${episode}/process`)).json.processing.status));
  assert.equal((await req('GET', `/api/podcasts/${show}/episodes/${episode}/process`)).json.processing.status, 'done');
  return { original, episode };
}
const age = (episode: string, days: number) =>
  db.query(`UPDATE auphonic_jobs SET finished_at = now() - make_interval(days => $2) WHERE episode_id = $1`, [episode, days]);
const job = async (episode: string) => (await db.query(`SELECT original_media_id, original_deleted_at FROM auphonic_jobs WHERE episode_id = $1 ORDER BY created_at DESC LIMIT 1`, [episode])).rows[0]!;

before(async () => {
  db = await setupDb('podsovereign_cleanup_test');
  mediaDir = await tempDir('cleanup-media');
  config = testConfig({ mediaDir, publicBaseUrl: 'http://feeds.mine.test', mediaBaseUrl: 'http://feeds.mine.test' });
  server = http.createServer(createApp({ db, config }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  worker = startLocalAudioWorker({ db, config });
  await req('POST', '/api/auth/register', { email: 'randy@example.com', password: 'correct horse battery' });
  show = (await req('POST', '/api/podcasts', { title: 'Garden Talk', slug: 'garden-talk' })).json.podcast.id;
  await req('PUT', `/api/podcasts/${show}/details`, { author: 'Johns Creek Studios', ownerName: 'Randy Black', language: 'en-us', link: 'https://gardentalk.example.com' });
  await req('PUT', `/api/podcasts/${show}/auphonic`, { enabled: true, provider: 'local', localPreset: 'loudness' });
});
after(async () => {
  worker.stop();
  await new Promise<void>((r) => server.close(() => r()));
  await db.close();
});

test('it is off by default and the settings are checked', async () => {
  let r = await req('GET', '/api/admin/site/cleanup');
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.days, null);
  assert.equal((await req('PUT', '/api/admin/site/cleanup', { days: 3 })).status, 400, 'too short to be safe');
  assert.equal((await req('PUT', '/api/admin/site/cleanup', { days: 'soon' })).status, 400);
  assert.equal((await req('PUT', `/api/podcasts/${show}/retention`, { days: 2 })).status, 400);
  r = await req('GET', `/api/podcasts/${show}/retention`);
  assert.deepEqual(r.json, { days: null, site: null });
});

test('nothing is deleted while it is off, or before the days have passed', opts, async () => {
  const a = await processed('gt001.mp3', 1);
  await age(a.episode, 400);
  assert.deepEqual(await cleanupOriginals(db, config), { files: 0, bytes: 0 }, 'off');
  assert.ok(existsSync(disk(a.original.url)));
  await req('PUT', '/api/admin/site/cleanup', { days: 30 });
  await age(a.episode, 5);
  assert.equal((await cleanupOriginals(db, config)).files, 0, 'only 5 days old');
  assert.ok(existsSync(disk(a.original.url)));
  assert.equal((await req('GET', '/api/admin/site/cleanup')).json.preview.due.files, 0);
});

test('originals of processed episodes are deleted after the site’s days; the episode keeps its audio', opts, async () => {
  const [a] = (await db.query(`SELECT episode_id FROM auphonic_jobs`)).rows as { episode_id: string }[];
  await age(a!.episode_id, 31);
  const before = (await req('GET', '/api/admin/site/cleanup')).json.preview;
  assert.equal(before.due.files, 1);
  assert.ok(before.due.bytes > 0);
  const ep = (await req('GET', `/api/podcasts/${show}/episodes/${a!.episode_id}`)).json.episode;
  const orig = await db.query(`SELECT public_path FROM media_files WHERE id = (SELECT original_media_id FROM auphonic_jobs WHERE episode_id = $1 ORDER BY created_at DESC LIMIT 1)`, [a!.episode_id]);
  const origFile = path.join(mediaDir, String(orig.rows[0]!.public_path));
  assert.ok(existsSync(origFile));

  const run = await req('POST', '/api/admin/site/cleanup/run');
  assert.equal(run.json.freed.files, 1);
  assert.ok(run.json.freed.bytes > 0);
  assert.ok(!existsSync(origFile), 'the original is gone from storage');
  const j = await job(a!.episode_id);
  assert.equal(j.original_media_id, null);
  assert.ok(j.original_deleted_at);
  assert.ok(existsSync(disk(ep.enclosure.url)), 'the processed audio, which the feed uses, is untouched');
  const view = (await req('GET', `/api/podcasts/${show}/episodes/${a!.episode_id}/process`)).json.processing;
  assert.equal(view.hasOriginal, false);
  assert.ok(view.originalDeletedAt);
  // Reprocessing would start from the already processed file, so it says no instead.
  const again = await req('POST', `/api/podcasts/${show}/episodes/${a!.episode_id}/process`, { reprocess: true });
  assert.equal(again.status, 400);
  assert.match(again.json.error ?? again.text, /original audio was deleted/);
  assert.equal((await cleanupOriginals(db, config)).files, 0, 'nothing left to do');
});

test('a show can keep its originals forever, or choose its own days', opts, async () => {
  const b = await processed('gt002.mp3', 2);
  await age(b.episode, 60);
  await req('PUT', `/api/podcasts/${show}/retention`, { days: 0 });
  assert.equal((await cleanupOriginals(db, config)).files, 0, 'this show keeps everything');
  assert.ok(existsSync(disk(b.original.url)));
  await req('PUT', `/api/podcasts/${show}/retention`, { days: 90 });
  assert.equal((await cleanupOriginals(db, config)).files, 0, 'the show’s 90 days, not the site’s 30');
  await req('PUT', `/api/podcasts/${show}/retention`, { days: null });
  assert.equal((await req('GET', `/api/podcasts/${show}/retention`)).json.days, null);
  assert.equal((await cleanupOriginals(db, config)).files, 1, 'follows the site again');
  assert.ok(!existsSync(disk(b.original.url)));
});

test('an original still being processed, or still the episode’s audio, is never deleted', opts, async () => {
  const c = await processed('gt003.mp3', 3);
  await age(c.episode, 60);
  await db.query(`INSERT INTO auphonic_jobs (podcast_id, episode_id, original_media_id, provider, status) VALUES ($1, $2, $3, 'local', 'processing')`, [show, c.episode, c.original.id]);
  assert.equal((await cleanupOriginals(db, config)).files, 0, 'a job is running');
  await db.query(`DELETE FROM auphonic_jobs WHERE status = 'processing'`);
  await db.query(`UPDATE episodes SET enclosure_media_id = $2 WHERE id = $1`, [c.episode, c.original.id]);
  assert.equal((await cleanupOriginals(db, config)).files, 0, 'it is the episode’s audio');
  assert.ok(existsSync(disk(c.original.url)));
});

test('the preview counts uploads nobody used, and the hourly cleanup removes them', opts, async () => {
  const stray = await upload('stray.mp3', await tone());
  await db.query(`UPDATE media_files SET created_at = now() - interval '3 days' WHERE id = $1`, [stray.id]);
  const p = (await req('GET', '/api/admin/site/cleanup')).json.preview;
  assert.equal(p.unused.files, 1);
  assert.ok(p.unused.bytes > 0);
  await cleanupUploads(db, config);
  assert.ok(!existsSync(disk(stray.url)));
  assert.equal((await req('GET', '/api/admin/site/cleanup')).json.preview.unused.files, 0);
});
