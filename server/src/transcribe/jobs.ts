/**
 * Transcripts made on this server: a queue of jobs (transcript_jobs), one at a time, taking turns with audio
 * processing. A finished job stores SRT, WebVTT, JSON and plain-text files for the episode and lists them
 * as podcast:transcript. A show can ask for this to happen on its own for new audio.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { exclusive } from '../audio/lock.js';
import { probeAudio } from '../audio/local.js';
import { purgeMedia } from '../cdn/purge.js';
import type { Config } from '../config.js';
import { maybeOne, one, type Db, type Queryable } from '../db/db.js';
import { mediaStem, storeExact } from '../media/naming.js';
import { pruneMedia } from '../media/prune.js';
import { getEpisode, updateEpisode } from '../publish/episodes.js';
import { storeFor } from '../storage/store.js';
import { srtToJson, srtToText, srtToVtt, staging } from '../auphonic/auphonic.js';
import { modelInfo, TranscribeError, transcribeFile, whisperLanguage, whisperStatus } from './whisper.js';
import os from 'node:os';

// ───────────── settings ─────────────

export async function siteTranscription(q: Queryable): Promise<{ model: string; threads: number | null }> {
  const r = await one<{ whisper_model: string; whisper_threads: number | null }>(q, `SELECT whisper_model, whisper_threads FROM site_settings WHERE id`);
  return { model: r.whisper_model, threads: r.whisper_threads };
}

export async function saveSiteTranscription(db: Db, input: { model?: unknown; threads?: unknown }) {
  const cur = await siteTranscription(db);
  let model = cur.model;
  if (input.model !== undefined) {
    if (typeof input.model !== 'string' || !modelInfo(input.model)) throw new TranscribeError('Choose one of the listed models');
    model = input.model;
  }
  let threads = cur.threads;
  if (input.threads !== undefined) {
    if (input.threads === null || input.threads === '') threads = null;
    else {
      const n = Number(input.threads);
      if (!Number.isInteger(n) || n < 1 || n > 64) throw new TranscribeError('Threads must be a whole number from 1 to 64, or empty for automatic');
      threads = n;
    }
  }
  await db.query(`UPDATE site_settings SET whisper_model = $1, whisper_threads = $2 WHERE id`, [model, threads]);
  return { model, threads };
}

export async function showTranscription(q: Queryable, podcastId: string) {
  const r = await one<{ transcribe_auto: boolean; transcribe_language: string | null; language: string | null }>(
    q, `SELECT transcribe_auto, transcribe_language, language FROM podcasts WHERE id = $1`, [podcastId]);
  return { auto: r.transcribe_auto, language: r.transcribe_language, showLanguage: r.language };
}

export async function saveShowTranscription(db: Db, podcastId: string, input: { auto?: unknown; language?: unknown }) {
  const cur = await showTranscription(db, podcastId);
  const auto = input.auto === undefined ? cur.auto : input.auto === true;
  let language = cur.language;
  if (input.language !== undefined) {
    if (input.language === null || input.language === '') language = null;
    else if (typeof input.language === 'string' && (input.language === 'auto' || /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(input.language.trim()))) language = input.language.trim();
    else throw new TranscribeError('Language must be a code like en or es, or “auto”');
  }
  // Turning it on starts from now: audio already in the show is left alone (each episode has its own button).
  await db.query(
    `UPDATE podcasts SET transcribe_auto = $2, transcribe_language = $3, transcribe_since = CASE WHEN $2 AND NOT transcribe_auto THEN now() ELSE transcribe_since END WHERE id = $1`,
    [podcastId, auto, language]);
  return showTranscription(db, podcastId);
}

// ───────────── queue ─────────────

export const ACTIVE = ['queued', 'processing', 'saving'];
let kick: (() => void) | null = null;

interface JobRow {
  id: string; podcast_id: string; episode_id: string; media_id: string | null; status: string; progress: number | null; model: string | null;
  language: string | null; error: string | null; result: Record<string, unknown> | null; created_at: Date; finished_at: Date | null;
}

export async function transcriptView(q: Queryable, episodeId: string) {
  const j = await maybeOne<JobRow>(q, `SELECT * FROM transcript_jobs WHERE episode_id = $1 ORDER BY created_at DESC LIMIT 1`, [episodeId]);
  if (!j) return null;
  const ahead = ACTIVE.includes(j.status) && j.status === 'queued'
    ? Number((await one<{ n: string }>(q, `SELECT count(*)::text AS n FROM transcript_jobs WHERE status IN ('queued', 'processing', 'saving') AND created_at < $1`, [j.created_at])).n)
    : 0;
  return {
    id: j.id, status: j.status, progress: j.progress, model: j.model, language: j.language, error: j.error, result: j.result,
    active: ACTIVE.includes(j.status), waitingBehind: ahead, finishedAt: j.finished_at ? new Date(j.finished_at).toISOString() : null,
  };
}

/** Queue a transcript for the episode's current audio. */
export async function queueTranscript(db: Db, config: Config, podcastId: string, episodeId: string, opts: { language?: string | null; auto?: boolean } = {}): Promise<void> {
  const st = await whisperStatus();
  if (!st.ok) throw new TranscribeError('whisper isn’t installed on this server. Update PodSovereign (the update installs it).');
  const e = !/^[0-9a-f-]{36}$/i.test(episodeId) ? null : await maybeOne<{ enclosure_media_id: string | null; enclosure_url: string | null }>(db, `SELECT enclosure_media_id, enclosure_url FROM episodes WHERE id = $1 AND podcast_id = $2`, [episodeId, podcastId]);
  if (!e) throw new TranscribeError('Episode not found');
  const media = e.enclosure_media_id
    ? await maybeOne<{ id: string }>(db, `SELECT id FROM media_files WHERE id = $1 AND status = 'done' AND storage_key IS NOT NULL`, [e.enclosure_media_id])
    : e.enclosure_url?.startsWith(config.mediaBaseUrl + '/')
      ? await maybeOne<{ id: string }>(db, `SELECT id FROM media_files WHERE podcast_id = $1 AND public_path = $2 AND status = 'done' AND storage_key IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [podcastId, e.enclosure_url.slice(config.mediaBaseUrl.length)])
      : null;
  if (!media) throw new TranscribeError('The episode’s audio isn’t stored on this site, so it can’t be transcribed here');
  const site = await siteTranscription(db);
  const show = await showTranscription(db, podcastId);
  const language = whisperLanguage(opts.language ?? show.language ?? show.showLanguage);
  const j = await maybeOne<{ id: string }>(
    db,
    `INSERT INTO transcript_jobs (podcast_id, episode_id, media_id, model, language)
     SELECT $1, $2, $3, $4, $5 WHERE NOT EXISTS (SELECT 1 FROM transcript_jobs WHERE episode_id = $2 AND status IN ('queued', 'processing', 'saving'))
     RETURNING id`,
    [podcastId, episodeId, media.id, site.model, language]);
  if (!j) throw new TranscribeError('A transcript is already being made for this episode', 409);
  kick?.();
}

/** New audio in shows that ask for transcripts: queue it (once per file; a failure isn't retried by itself). */
export async function queueAutoTranscripts(db: Db, config: Config, log?: (m: string) => void): Promise<number> {
  if (!(await whisperStatus()).ok) return 0;
  const { rows } = await db.query<{ id: string; podcast_id: string }>(
    `SELECT e.id, e.podcast_id FROM episodes e
       JOIN podcasts p ON p.id = e.podcast_id AND p.transcribe_auto
       JOIN media_files m ON m.id = e.enclosure_media_id AND m.status = 'done' AND m.kind = 'audio' AND m.storage_key IS NOT NULL
      WHERE m.created_at > p.transcribe_since
        AND NOT EXISTS (SELECT 1 FROM transcript_jobs j WHERE j.episode_id = e.id AND j.media_id = e.enclosure_media_id)
        AND NOT EXISTS (SELECT 1 FROM auphonic_jobs a WHERE a.episode_id = e.id AND a.status IN ('starting', 'processing', 'importing'))
        AND (NOT EXISTS (SELECT 1 FROM tag_elements t WHERE t.episode_id = e.id AND t.ns_prefix = 'podcast' AND t.name = 'transcript')
             OR EXISTS (SELECT 1 FROM transcript_jobs j WHERE j.episode_id = e.id AND j.status = 'done'))
      ORDER BY m.created_at LIMIT 5`);
  let n = 0;
  for (const r of rows) {
    try {
      await queueTranscript(db, config, r.podcast_id, r.id, { auto: true });
      n++;
    } catch (e) {
      log?.(`transcripts: ${(e as Error).message}`);
    }
  }
  return n;
}

// ───────────── running ─────────────

const fail = (db: Db, id: string, error: string) =>
  db.query(`UPDATE transcript_jobs SET status = 'failed', error = $2, updated_at = now(), finished_at = now() WHERE id = $1`, [id, error]);

/** Run the oldest queued job. Returns false when nothing was waiting. */
export function runNextTranscript(db: Db, config: Config, log?: (m: string) => void): Promise<boolean> {
  return exclusive(async () => {
    const j = await maybeOne<JobRow>(
      db,
      `UPDATE transcript_jobs SET status = 'processing', progress = 0, error = NULL, updated_at = now()
        WHERE id = (SELECT id FROM transcript_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
    if (!j) return false;
    const tmp: string[] = [];
    try {
      await runJob(db, config, j, tmp, log);
    } catch (e) {
      log?.(`transcripts ${j.id}: ${(e as Error).message}`);
      await fail(db, j.id, (e as Error).message);
    } finally {
      for (const f of tmp) await rm(f, { force: true });
    }
    return true;
  });
}

async function runJob(db: Db, config: Config, j: JobRow, tmp: string[], log?: (m: string) => void) {
  const m = j.media_id
    ? await maybeOne<{ storage_key: string | null; storage_provider: string | null; original_name: string | null; public_path: string }>(
      db, `SELECT storage_key, storage_provider, original_name, public_path FROM media_files WHERE id = $1 AND status = 'done'`, [j.media_id])
    : null;
  if (!m?.storage_key) throw new TranscribeError('The episode’s audio is no longer stored on this site');
  const site = await siteTranscription(db);
  await mkdir(staging(config), { recursive: true });
  const id = randomBytes(8).toString('hex');
  const src = path.join(staging(config), `${id}-tr${path.extname(m.original_name ?? '') || '.audio'}`);
  const work = path.join(staging(config), `${id}-tr`);
  tmp.push(src, `${work}.wav`, `${work}.srt`);
  await storeFor(config, m.storage_provider).getToFile(m.storage_key, src);
  const audio = await probeAudio(src);

  const started = Date.now();
  let last = -1;
  let writing: Promise<unknown> = Promise.resolve();
  const threads = site.threads ?? Math.max(1, Math.min(os.availableParallelism(), 8));
  const t = await transcribeFile(config, src, work, { model: j.model ?? site.model, language: j.language ?? 'auto', threads }, (pct) => {
    if (pct === last || (pct < 99 && pct - last < 2)) return;
    last = pct;
    writing = writing.then(() => db.query(`UPDATE transcript_jobs SET progress = $2, updated_at = now() WHERE id = $1`, [j.id, pct])).catch(() => {});
  });
  await writing;
  await db.query(`UPDATE transcript_jobs SET status = 'saving', progress = 100, updated_at = now() WHERE id = $1`, [j.id]);

  const { slug, language: showLang } = await one<{ slug: string; language: string | null }>(db, `SELECT slug, language FROM podcasts WHERE id = $1`, [j.podcast_id]);
  const stem = mediaStem({ original_name: m.original_name, public_path: m.public_path }) || `${slug}-${j.episode_id.slice(0, 8)}`;
  const tag = showLang && whisperLanguage(showLang) === t.language ? showLang : t.language === 'auto' ? null : t.language;
  const files: { ext: string; mime: string; type: string; body: string; rel?: string }[] = [
    { ext: 'srt', mime: 'application/x-subrip', type: 'application/x-subrip', body: t.srt, rel: 'captions' },
    { ext: 'vtt', mime: 'text/vtt', type: 'text/vtt', body: srtToVtt(t.srt), rel: 'captions' },
    { ext: 'json', mime: 'application/json', type: 'application/json', body: srtToJson(t.srt) },
    { ext: 'txt', mime: 'text/plain', type: 'text/plain', body: srtToText(t.srt) },
  ];
  const replaced: string[] = [];
  const made: Record<string, unknown>[] = [];
  for (const f of files) {
    const file = path.join(staging(config), `${id}-out.${f.ext}`);
    tmp.push(file);
    await writeFile(file, f.body);
    const r = await storeExact(db, config, { podcastId: j.podcast_id, episodeId: j.episode_id, slug, dir: 'transcripts', name: `${stem}.${f.ext}`, file, kind: 'transcript', mime: f.mime });
    if (r.replaced) replaced.push(r.publicPath);
    made.push({ mediaId: r.id, type: f.type, language: tag, rel: f.rel ?? null });
  }
  // Transcripts of other kinds that were added by hand (an HTML page, say) stay; ours replace the earlier ones of the same four types.
  const mine = new Set(files.map((f) => f.type));
  const current = await getEpisode(db, j.podcast_id, j.episode_id);
  const kept = current.transcripts.filter((x) => !mine.has(x.type)).map((x) => ({ url: x.url, type: x.type, language: x.language, rel: x.rel }));
  const result = { cues: t.cues, words: t.words, language: t.language, model: j.model ?? site.model, audioSeconds: Math.round(audio.duration), seconds: Math.round((Date.now() - started) / 1000) };
  const dropped = await db.tx(async (q) => {
    const r = await updateEpisode(q, config, j.podcast_id, j.episode_id, { transcripts: [...made, ...kept] });
    await q.query(`UPDATE transcript_jobs SET status = 'done', progress = 100, error = NULL, result = $2, language = $3, updated_at = now(), finished_at = now() WHERE id = $1`, [j.id, JSON.stringify(result), t.language]);
    return r.dropped;
  });
  await pruneMedia(db, config, j.podcast_id, dropped, log);
  await purgeMedia(db, config, replaced, log);
  log?.(`transcripts: episode ${j.episode_id} (${result.cues} cues, ${result.seconds}s for ${result.audioSeconds}s of audio)`);
}

/** Runs queued jobs one at a time and queues new audio for shows that ask for transcripts. A job cut short by a restart is queued again. */
export function startTranscriptWorker(deps: { db: Db; config: Config; log?: (m: string) => void }, everyMs = 10_000) {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    void (async () => {
      try {
        await queueAutoTranscripts(deps.db, deps.config, deps.log);
        while (await runNextTranscript(deps.db, deps.config, deps.log));
      } catch (e) {
        deps.log?.(`transcript worker: ${(e as Error).message}`);
      } finally {
        busy = false;
      }
    })();
  };
  void deps.db.query(`UPDATE transcript_jobs SET status = 'queued', progress = NULL WHERE status IN ('processing', 'saving')`).catch(() => {}).then(tick);
  kick = tick;
  const timer = setInterval(tick, everyMs);
  return { stop: () => { clearInterval(timer); kick = null; } };
}
