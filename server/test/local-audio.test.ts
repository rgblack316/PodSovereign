import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startLocalAudioWorker } from '../src/audio/jobs.js';
import { cleanOptions, ffmpegStatus, filterChain, FORMATS, optionsFor, PRESETS, probeAudio, processFile, RNNOISE_MODEL } from '../src/audio/local.js';
import type { Db } from '../src/db/db.js';
import { createApp } from '../src/http/app.js';
import { setupDb, tempDir, testConfig } from './support/env.js';

const HAVE_FFMPEG = (await ffmpegStatus()).ok;
const opts = { skip: HAVE_FFMPEG ? false : 'ffmpeg isn’t installed here' };

let db: Db;
let server: http.Server;
let base: string;
let mediaDir: string;
let worker: { stop: () => void };
let config: ReturnType<typeof testConfig>;
let show: string;
let episode: string;
let original: any;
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
const processing = async () => (await req('GET', `/api/podcasts/${show}/episodes/${episode}/process`)).json.processing;
const disk = (url: string) => path.join(mediaDir, new URL(url).pathname);

/** Quiet, noisy speech-like tone: far below the loudness target. */
async function tone(file: string, seconds: number, volume = 0.05) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=220:d=${seconds},volume=${volume}`, '-f', 'lavfi', '-i', `anoisesrc=d=${seconds}:a=0.01`,
    '-filter_complex', '[0][1]amix=inputs=2', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k', file]);
  return readFile(file);
}

before(async () => {
  db = await setupDb('podsovereign_local_audio_test');
  mediaDir = await tempDir('local-audio-media');
  config = testConfig({ mediaDir, publicBaseUrl: 'http://feeds.mine.test', mediaBaseUrl: 'http://feeds.mine.test' });
  server = http.createServer(createApp({ db, config }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  worker = startLocalAudioWorker({ db, config });
  await req('POST', '/api/auth/register', { email: 'randy@example.com', password: 'correct horse battery' });
  show = (await req('POST', '/api/podcasts', { title: 'Garden Talk', slug: 'garden-talk' })).json.podcast.id;
  await req('PUT', `/api/podcasts/${show}/details`, { author: 'Johns Creek Studios', ownerName: 'Randy Black', language: 'en-us', link: 'https://gardentalk.example.com' });
});
after(async () => {
  worker.stop();
  await new Promise<void>((r) => server.close(() => r()));
  await db.close();
});

test('filter chains follow the options; custom options are checked', () => {
  assert.deepEqual(filterChain(PRESETS.loudness), ['aformat=channel_layouts=stereo']);
  const voice = filterChain(PRESETS.voice);
  assert.deepEqual(voice.map((f) => f.split('=')[0]), ['aformat', 'highpass', 'afftdn', 'deesser', 'acompressor']);
  assert.equal(filterChain({ ...PRESETS.voice, format: '64-mono' })[0], 'aformat=channel_layouts=mono');
  assert.deepEqual(Object.entries(FORMATS).map(([k, v]) => [k, v.kbps, v.channels]), [['64-mono', 64, 1], ['128-mono', 128, 1], ['128-stereo', 128, 2], ['256-stereo', 256, 2]]);
  assert.equal(optionsFor('voice', { ...PRESETS.voice, format: '256-stereo' }).format, '256-stereo', 'the output format is the show’s whatever the preset');
  assert.throws(() => cleanOptions({ format: '96-mono' }), /Output/);
  const studio = filterChain(PRESETS.studio).map((f) => f.split('=')[0]);
  assert.deepEqual(studio, ['aformat', 'highpass', 'arnndn', 'deesser', 'dynaudnorm', 'agate', 'acompressor']);
  assert.ok(filterChain(PRESETS.studio).find((f) => f.startsWith('arnndn'))!.includes(RNNOISE_MODEL), 'the bundled model');
  assert.ok(existsSync(RNNOISE_MODEL), 'the model file ships with the app');
  assert.equal(cleanOptions({ noise: 'ai', leveling: 'adaptive' }).noise, 'ai');
  assert.ok(filterChain(cleanOptions({ noise: 'strong', leveling: 'strong' })).some((f) => f.startsWith('dynaudnorm')));
  assert.throws(() => cleanOptions({ noise: 'loud' }), /Noise reduction/);
  assert.throws(() => cleanOptions({ loudness: -5 }), /Loudness target/);
  assert.equal(cleanOptions({ loudness: -18 }).loudness, -18);
});

test('show settings: choose this server, a preset and custom options', opts, async () => {
  let r = await req('GET', `/api/podcasts/${show}/auphonic`);
  assert.equal(r.json.local.available, true);
  assert.equal(typeof r.json.local.aiNoise, 'boolean');
  assert.equal(r.json.settings.provider, 'auphonic');
  assert.equal((await req('PUT', `/api/podcasts/${show}/auphonic`, { provider: 'cloud' })).status, 400);
  assert.equal((await req('PUT', `/api/podcasts/${show}/auphonic`, { provider: 'local', localPreset: 'loud' })).status, 400);
  assert.equal((await req('PUT', `/api/podcasts/${show}/auphonic`, { provider: 'local', localOptions: { noise: 'max' } })).status, 400);
  assert.equal((await req('PUT', `/api/podcasts/${show}/auphonic`, { provider: 'local', localOptions: { format: '320-stereo' } })).status, 400);
  assert.equal((await req('PUT', `/api/podcasts/${show}/auphonic`, { provider: 'local', localPreset: 'studio' })).status, 200, 'the Studio voice preset is accepted');
  assert.equal((await req('GET', `/api/podcasts/${show}/auphonic`)).json.settings.localPreset, 'studio');
  r = await req('PUT', `/api/podcasts/${show}/auphonic`, { enabled: true, provider: 'local', localPreset: 'voice' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.settings.provider, 'local');
  assert.equal(r.json.settings.enabled, true, 'no Auphonic preset needed');
});

test('an upload is processed on this server: loudness reached, original kept, published when done', opts, async () => {
  original = await upload('gt001.mp3', await tone(path.join(await tempDir('tone'), 'a.mp3'), 5));
  const r = await req('POST', `/api/podcasts/${show}/episodes`, { title: 'Tomatoes', episode: 1, status: 'draft' });
  assert.equal(r.status, 201, r.text);
  episode = r.json.episode.id;
  const p = await req('POST', `/api/podcasts/${show}/episodes/${episode}/process`, { mediaId: original.id, publish: { pubDate: null } });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.json.processing.provider, 'local');
  assert.equal(p.json.processing.publishWhenDone, true);
  await waitFor(async () => ['done', 'failed'].includes((await processing()).status));
  const v = await processing();
  assert.equal(v.status, 'done', v.error);
  assert.equal(v.progress, 100);
  assert.ok(Math.abs(v.result.outputLufs - -16) < 1, `output ${v.result.outputLufs}`);
  assert.ok(v.result.inputLufs < -35, 'the source was quiet');
  assert.equal(v.result.target, -16);

  const ep = (await req('GET', `/api/podcasts/${show}/episodes/${episode}`)).json.episode;
  assert.equal(ep.inFeed, true, 'published once processing finished');
  assert.match(ep.enclosure.url, /\/garden-talk\/media\/audio\/gt001\.mp3$/, 'named after the upload');
  const out = disk(ep.enclosure.url);
  const probed = await probeAudio(out);
  assert.ok(Math.abs(probed.duration - 5) < 0.5);
  assert.ok((await stat(disk(original.url))).size > 0, 'the original is kept for reprocessing');
  assert.ok(!(await readFile(out)).equals(await readFile(disk(original.url))), 'the processed file replaced the upload as the episode’s audio');
});

test('Reprocess uses the kept original with the show’s current options', opts, async () => {
  await req('PUT', `/api/podcasts/${show}/auphonic`, { localPreset: 'custom', localOptions: { loudness: -20, noise: 'off', leveling: 'off', rumble: false, deess: false } });
  const r = await req('POST', `/api/podcasts/${show}/episodes/${episode}/process`, { reprocess: true });
  assert.equal(r.status, 200, r.text);
  await waitFor(async () => (await processing()).status === 'done');
  const v = await processing();
  assert.equal(v.result.target, -20);
  assert.ok(Math.abs(v.result.outputLufs - -20) < 1, `output ${v.result.outputLufs}`);
});

test('silent audio fails with a plain message and leaves the episode as it was', opts, async () => {
  const dir = await tempDir('silent');
  const f = path.join(dir, 's.mp3');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '3', '-c:a', 'libmp3lame', f]);
  const silent = await upload('quiet01.mp3', await readFile(f));
  const e2 = (await req('POST', `/api/podcasts/${show}/episodes`, { title: 'Silence', episode: 2, status: 'draft' })).json.episode.id;
  const r = await req('POST', `/api/podcasts/${show}/episodes/${e2}/process`, { mediaId: silent.id });
  assert.equal(r.status, 200, r.text);
  await waitFor(async () => ['done', 'failed'].includes((await req('GET', `/api/podcasts/${show}/episodes/${e2}/process`)).json.processing.status));
  const v = (await req('GET', `/api/podcasts/${show}/episodes/${e2}/process`)).json.processing;
  assert.equal(v.status, 'failed');
  assert.match(v.error, /silent/);
  assert.equal((await req('GET', `/api/podcasts/${show}/episodes/${e2}`)).json.episode.inFeed, false);
});

/** Streams of a file as ffprobe sees them. */
const streams = (file: string): { codec_type: string; codec_name: string; channels?: number; bit_rate?: string; width?: number; disposition?: { attached_pic?: number } }[] =>
  JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,channels,bit_rate,width:stream_disposition=attached_pic', '-of', 'json', file]).toString()).streams;

test('the output bitrate and channels follow the show’s choice; the episode’s artwork becomes the MP3’s cover', opts, async () => {
  const dir = await tempDir('cover');
  const png = path.join(dir, 'art.png');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=teal:s=900x900:d=1', '-frames:v', '1', png]);
  const art = await upload('ep1-art.png', await readFile(png));
  assert.equal((await req('PATCH', `/api/podcasts/${show}/episodes/${episode}`, { image: { mediaId: art.id } })).status, 200);
  const expect: [string, number, number][] = [['64-mono', 1, 64000], ['128-mono', 1, 128000], ['256-stereo', 2, 256000]];
  for (const [format, channels, bitRate] of expect) {
    const put = await req('PUT', `/api/podcasts/${show}/auphonic`, { localPreset: 'voice', localOptions: { format } });
    assert.equal(put.status, 200, put.text);
    assert.equal(put.json.settings.localOptions.format, format);
    assert.equal((await req('POST', `/api/podcasts/${show}/episodes/${episode}/process`, { reprocess: true })).status, 200);
    await waitFor(async () => ['done', 'failed'].includes((await processing()).status));
    const v = await processing();
    assert.equal(v.status, 'done', v.error);
    assert.equal(v.result.format, format);
    assert.equal(v.result.cover, true);
    assert.equal(v.result.target, channels === 1 ? -19 : -16, 'mono is leveled to -19 LUFS, stereo to -16');
    const ep = (await req('GET', `/api/podcasts/${show}/episodes/${episode}`)).json.episode;
    const s = streams(disk(ep.enclosure.url));
    const audio = s.find((x) => x.codec_type === 'audio')!;
    assert.equal(audio.channels, channels);
    assert.equal(Number(audio.bit_rate), bitRate);
    const pic = s.find((x) => x.codec_type === 'video')!;
    assert.ok(pic && pic.disposition?.attached_pic === 1, 'the artwork is the cover picture');
  }
  // Writing chapters into the new MP3 keeps its cover.
  let ch = await req('PUT', `/api/podcasts/${show}/episodes/${episode}/chapters`, { chapters: [{ startTime: 0, title: 'Intro' }, { startTime: 2, title: 'Next' }], writeToMp3: true });
  assert.equal(ch.status, 200, ch.text);
  for (let i = 0; i < 100 && ch.json.writing; i++) {
    await new Promise((r) => setTimeout(r, 50));
    ch = await req('GET', `/api/podcasts/${show}/episodes/${episode}/chapters`);
  }
  assert.equal(ch.json.mp3Write.status, 'done', ch.json.mp3Write.error);
  const url = (await req('GET', `/api/podcasts/${show}/episodes/${episode}`)).json.episode.enclosure.url;
  assert.ok(streams(disk(url)).some((x) => x.codec_type === 'video'), 'cover kept after chapters are written');
});

test('with no stored artwork the MP3 simply has no cover', opts, async () => {
  const dir = await tempDir('nocover');
  const f = path.join(dir, 'n.mp3');
  const up = await upload('nocover01.mp3', await tone(f, 2));
  const e4 = (await req('POST', `/api/podcasts/${show}/episodes`, { title: 'No art', episode: 4, status: 'draft' })).json.episode.id;
  await req('POST', `/api/podcasts/${show}/episodes/${e4}/process`, { mediaId: up.id });
  await waitFor(async () => (await req('GET', `/api/podcasts/${show}/episodes/${e4}/process`)).json.processing.status === 'done');
  const v = (await req('GET', `/api/podcasts/${show}/episodes/${e4}/process`)).json.processing;
  assert.equal(v.result.cover, false);
});

// ───────────── Studio voice vs Voice clean on speech over hiss ─────────────

const HAVE_SPEECH = HAVE_FFMPEG && spawnSync('espeak-ng', ['--version']).status === 0;

/** RMS level in dB of seconds a..b of a file. */
function rmsDb(file: string, a: number, b: number): number {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-ss', String(a), '-t', String(b - a), '-i', file, '-af', 'astats=measure_overall=RMS_level:measure_perchannel=none', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = [...r.stderr.matchAll(/RMS level dB:\s*(-?[\d.]+|-inf)/g)].pop();
  return !m || m[1] === '-inf' ? -120 : Number(m[1]);
}

test('Studio voice evens out a loud and a quiet speaker and keeps the hiss between words down', { skip: HAVE_SPEECH ? false : 'needs ffmpeg and espeak-ng' }, async () => {
  const dir = await tempDir('studio');
  const f = (n: string) => path.join(dir, n);
  const ff = (...a: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
  execFileSync('espeak-ng', ['-v', 'en-us', '-s', '150', '-w', f('a.wav'), 'Welcome back to the show. Today we are talking about growing tomatoes in a small backyard garden.']);
  execFileSync('espeak-ng', ['-v', 'en-us+f3', '-s', '150', '-w', f('b.wav'), 'That is right. The trick is to water early in the morning and stake the plants before they get tall.']);
  for (const n of ['a', 'b']) ff('-i', f(`${n}.wav`), '-ar', '44100', '-ac', '1', f(`${n}44.wav`));
  const da = (await probeAudio(f('a44.wav'))).duration;
  const db_ = (await probeAudio(f('b44.wav'))).duration;
  // loud, pause, quiet, pause, loud, pause, quiet, pause
  ff('-i', f('a44.wav'), '-i', f('b44.wav'), '-filter_complex',
    '[0]volume=0.35,apad=pad_dur=1.5[a];[1]volume=0.07,apad=pad_dur=1.5[b];[0]volume=0.35,apad=pad_dur=1.5[c];[1]volume=0.07,apad=pad_dur=1.5[d];[a][b][c][d]concat=n=4:v=0:a=1[s]', '-map', '[s]', f('speech.wav'));
  const total = (await probeAudio(f('speech.wav'))).duration;
  ff('-f', 'lavfi', '-i', `anoisesrc=d=${total}:c=pink:a=0.025:r=44100`, '-f', 'lavfi', '-i', `sine=f=60:d=${total}:r=44100,volume=0.006`, '-i', f('speech.wav'),
    '-filter_complex', '[0][1][2]amix=inputs=3:normalize=0,aformat=channel_layouts=stereo', '-c:a', 'pcm_s16le', f('noisy.wav'));
  const seg = [0, da + 1.5, da + db_ + 3, 2 * da + db_ + 4.5];
  const speech = [[seg[0]! + 0.5, seg[0]! + da - 0.5], [seg[1]! + 0.5, seg[1]! + db_ - 0.5], [seg[2]! + 0.5, seg[2]! + da - 0.5], [seg[3]! + 0.5, seg[3]! + db_ - 0.5]] as const;
  const gaps = [[da + 0.3, da + 1.2], [seg[1]! + db_ + 0.3, seg[1]! + db_ + 1.2], [seg[2]! + da + 0.3, seg[2]! + da + 1.2]] as const;
  const measure = async (preset: 'voice' | 'studio') => {
    const out = f(`${preset}.mp3`);
    const r = await processFile(f('noisy.wav'), out, PRESETS[preset], () => {});
    assert.ok(Math.abs((r.outputLufs ?? -99) - r.target) < 1.5, `${preset} reaches the loudness target (${r.outputLufs})`);
    const loud = (rmsDb(out, ...speech[0]) + rmsDb(out, ...speech[2])) / 2;
    const quiet = (rmsDb(out, ...speech[1]) + rmsDb(out, ...speech[3])) / 2;
    const gap = gaps.reduce((s, g) => s + rmsDb(out, g[0], g[1]), 0) / gaps.length;
    return { spread: loud - quiet, snr: quiet - gap };
  };
  const voice = await measure('voice');
  const studio = await measure('studio');
  assert.ok(studio.spread < voice.spread - 3, `speaker spread: studio ${studio.spread.toFixed(1)} dB, voice ${voice.spread.toFixed(1)} dB`);
  assert.ok(studio.snr > voice.snr + 10, `the quiet speaker over the hiss: studio ${studio.snr.toFixed(1)} dB, voice ${voice.snr.toFixed(1)} dB`);
});

test('a job found mid-run after a restart is queued again', opts, async () => {
  const e3 = (await req('POST', `/api/podcasts/${show}/episodes`, { title: 'Restart', episode: 3, status: 'draft' })).json.episode.id;
  const up = await upload('gt003.mp3', await tone(path.join(await tempDir('tone3'), 'c.mp3'), 2));
  await db.query(`INSERT INTO auphonic_jobs (podcast_id, episode_id, original_media_id, provider, status) VALUES ($1, $2, $3, 'local', 'processing')`, [show, e3, up.id]);
  worker.stop();
  worker = startLocalAudioWorker({ db, config });
  await waitFor(async () => (await db.query<{ status: string }>(`SELECT status FROM auphonic_jobs WHERE episode_id = $1`, [e3])).rows[0]!.status === 'done');
});

test('the admin page reports ffmpeg', opts, async () => {
  const r = await req('GET', '/api/admin/site/audio');
  assert.equal(r.json.ffmpeg.ok, true);
  assert.match(r.json.ffmpeg.version, /\d/);
  assert.equal(typeof r.json.queued, 'number');
});
