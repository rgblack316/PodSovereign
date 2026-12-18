/**
 * The worker for audio processed on this server: one job at a time, oldest
 * first. A job is an auphonic_jobs row with provider 'local'. It waits as
 * 'starting', runs as 'processing', stores its result as 'importing', and
 * ends 'done' or 'failed'. The original upload is kept for reprocessing.
 */
import { randomBytes } from 'node:crypto';
import { exclusive } from './lock.js';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { purgeMedia } from '../cdn/purge.js';
import type { Config } from '../config.js';
import { maybeOne, one, type Db } from '../db/db.js';
import { storeExact } from '../media/naming.js';
import { pruneMedia } from '../media/prune.js';
import { getChapters, startMp3ChapterWrite } from '../publish/chapters.js';
import { updateEpisode } from '../publish/episodes.js';
import { storeFor } from '../storage/store.js';
import { baseName, failJobPublic, isPublicNow, setLocalKick, showSettings, staging } from '../auphonic/auphonic.js';
import { optionsFor, probeAudio, processFile } from './local.js';

/** The episode's artwork, else the show's, when it is stored on this site. Written to a staging file. */
async function coverFile(db: Db, config: Config, j: LocalJob, dest: string): Promise<string | null> {
  const e = await maybeOne<{ a: string | null; b: string | null }>(
    db, `SELECT e.itunes_image_url AS a, p.image_url AS b FROM episodes e JOIN podcasts p ON p.id = e.podcast_id WHERE e.id = $1`, [j.episode_id]);
  for (const url of [e?.a, e?.b]) {
    if (!url || !url.startsWith(config.mediaBaseUrl + '/')) continue;
    const m = await maybeOne<{ storage_key: string | null; storage_provider: string | null }>(
      db, `SELECT storage_key, storage_provider FROM media_files WHERE podcast_id = $1 AND public_path = $2 AND kind = 'image' AND status = 'done' ORDER BY created_at DESC LIMIT 1`,
      [j.podcast_id, url.slice(config.mediaBaseUrl.length)]);
    if (!m?.storage_key) continue;
    try {
      await storeFor(config, m.storage_provider).getToFile(m.storage_key, dest);
      return dest;
    } catch { /* try the next one */ }
  }
  return null;
}

interface LocalJob {
  id: string; podcast_id: string; episode_id: string; original_media_id: string | null;
  publish_intent: { pubDate: string | null } | null;
}

/** Process one queued job. Returns false when nothing was waiting. */
export function runNextLocalJob(db: Db, config: Config, log?: (m: string) => void): Promise<boolean> {
  return exclusive(() => claimAndRun(db, config, log));
}

async function claimAndRun(db: Db, config: Config, log?: (m: string) => void): Promise<boolean> {
  const j = await maybeOne<LocalJob>(
    db,
    `UPDATE auphonic_jobs SET status = 'processing', status_string = 'Starting', progress = 0, updated_at = now()
      WHERE id = (SELECT id FROM auphonic_jobs WHERE provider = 'local' AND status = 'starting' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, podcast_id, episode_id, original_media_id, publish_intent`,
  );
  if (!j) return false;
  const tmp: string[] = [];
  try {
    await runJob(db, config, j, tmp, log);
  } catch (e) {
    log?.(`audio ${j.id}: ${(e as Error).message}`);
    await failJobPublic(db, j.id, (e as Error).message);
  } finally {
    for (const f of tmp) await rm(f, { force: true });
  }
  return true;
}

async function runJob(db: Db, config: Config, j: LocalJob, tmp: string[], log?: (m: string) => void) {
  const m = j.original_media_id
    ? await maybeOne<{ storage_key: string | null; storage_provider: string | null; original_name: string | null }>(
      db, `SELECT storage_key, storage_provider, original_name FROM media_files WHERE id = $1 AND status = 'done'`, [j.original_media_id])
    : null;
  if (!m?.storage_key) throw new Error('The original audio is no longer stored on this site');
  const s = await showSettings(db, j.podcast_id);
  const opts = optionsFor(s.localPreset, s.localOptions);
  await mkdir(staging(config), { recursive: true });
  const id = randomBytes(8).toString('hex');
  const src = path.join(staging(config), `${id}-in${path.extname(m.original_name ?? '') || '.audio'}`);
  const out = path.join(staging(config), `${id}-out.mp3`);
  const art = path.join(staging(config), `${id}-cover`);
  tmp.push(src, out, art);
  await storeFor(config, m.storage_provider).getToFile(m.storage_key, src);
  const cover = await coverFile(db, config, j, art);

  let last = -1;
  let writing: Promise<unknown> = Promise.resolve();
  const result = await processFile(src, out, opts, (pct) => {
    if (pct === last || (pct < 100 && pct - last < 2)) return;
    last = pct;
    writing = writing.then(() => db.query(
      `UPDATE auphonic_jobs SET progress = $2, status_string = $3, updated_at = now() WHERE id = $1`,
      [j.id, pct, pct < 49 ? 'Measuring loudness' : 'Cleaning and leveling'],
    )).catch(() => {});
  }, cover);
  await writing;
  await db.query(`UPDATE auphonic_jobs SET status = 'importing', status_string = 'Saving', progress = 100, updated_at = now() WHERE id = $1`, [j.id]);

  const { slug } = await one<{ slug: string }>(db, `SELECT slug FROM podcasts WHERE id = $1`, [j.podcast_id]);
  const stem = await baseName(db, j.original_media_id, `${slug}-${j.episode_id.slice(0, 8)}`);
  const dur = (await probeAudio(out)).duration;
  // The processed file takes the upload's name; the original moves aside (kept for reprocessing).
  const stored = await storeExact(db, config, {
    podcastId: j.podcast_id, episodeId: j.episode_id, slug, dir: 'audio', name: `${stem}.mp3`, file: out,
    kind: 'audio', mime: 'audio/mpeg', duration: Math.round(dur), keep: j.original_media_id,
  });
  const e = (await maybeOne<{ status: string; pub_date: Date | null }>(db, `SELECT status, pub_date FROM episodes WHERE id = $1`, [j.episode_id]))!;
  const input: Record<string, unknown> = { enclosure: { mediaId: stored.id } };
  if (j.publish_intent && !isPublicNow(e)) {
    input.status = 'published';
    input.pubDate = j.publish_intent.pubDate ?? null;
  }
  const dropped = await db.tx(async (q) => {
    const r = await updateEpisode(q, config, j.podcast_id, j.episode_id, input);
    await q.query(`UPDATE auphonic_jobs SET status = 'done', status_string = 'Done', error = NULL, result = $2, updated_at = now(), finished_at = now() WHERE id = $1`, [j.id, JSON.stringify(result)]);
    return r.dropped;
  });
  await pruneMedia(db, config, j.podcast_id, dropped, log);
  await purgeMedia(db, config, stored.replaced ? [stored.publicPath] : [], log);
  // Chapters written into the old MP3 are written into the new one.
  const { chapters } = await getChapters(db, config, j.podcast_id, j.episode_id).catch(() => ({ chapters: [] as unknown[] }));
  if (chapters.length) startMp3ChapterWrite(db, config, j.podcast_id, j.episode_id, log);
  log?.(`audio: episode ${j.episode_id} processed on this server (${result.inputLufs} → ${result.outputLufs} LUFS)`);
}

/** Runs queued jobs one at a time. A job interrupted by a restart is queued again. */
export function startLocalAudioWorker(deps: { db: Db; config: Config; log?: (m: string) => void }, everyMs = 10_000) {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    void (async () => {
      try {
        while (await runNextLocalJob(deps.db, deps.config, deps.log));
      } catch (e) {
        deps.log?.(`audio worker: ${(e as Error).message}`);
      } finally {
        busy = false;
      }
    })();
  };
  void deps.db.query(`UPDATE auphonic_jobs SET status = 'starting', progress = NULL WHERE provider = 'local' AND status IN ('processing', 'importing')`)
    .catch(() => {}).then(tick);
  setLocalKick(tick);
  const timer = setInterval(tick, everyMs);
  return { stop: () => { clearInterval(timer); setLocalKick(null); } };
}
