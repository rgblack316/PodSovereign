/**
 * Freeing storage. Two kinds of file can go:
 *  - the original upload kept after an episode was processed (it's what Reprocess starts from), once the
 *    retention period has passed. Off unless the site or the show asks for it.
 *  - uploads nobody used (never saved into an episode or the show), which cleanupUploads already removes
 *    after 2 days; this module only counts them for the preview.
 * Nothing in use is touched: the episode's current audio, artwork, transcripts and chapters are never candidates.
 */
import type { Config } from '../config.js';
import { maybeOne, one, type Db, type Queryable } from '../db/db.js';
import { isReferenced, pruneMedia } from './prune.js';

export class CleanupError extends Error {}

export const MIN_DAYS = 7;

const checkDays = (v: unknown, allowZero: boolean): number | null => {
  if (v === null || v === '' || v === undefined) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n > 3650 || (n !== 0 && n < MIN_DAYS)) throw new CleanupError(`Choose ${allowZero ? 'keep forever, ' : ''}or at least ${MIN_DAYS} days`);
  if (n === 0 && !allowZero) return null;
  return n;
};

export async function siteRetention(q: Queryable): Promise<number | null> {
  const r = await one<{ original_retention_days: number | null }>(q, `SELECT original_retention_days FROM site_settings WHERE id`);
  return r.original_retention_days || null;
}

export async function saveSiteRetention(db: Db, days: unknown): Promise<number | null> {
  const n = checkDays(days, false);
  await db.query(`UPDATE site_settings SET original_retention_days = $1 WHERE id`, [n]);
  return n;
}

export async function showRetention(q: Queryable, podcastId: string): Promise<{ days: number | null; site: number | null }> {
  const r = await one<{ original_retention_days: number | null }>(q, `SELECT original_retention_days FROM podcasts WHERE id = $1`, [podcastId]);
  return { days: r.original_retention_days, site: await siteRetention(q) };
}

export async function saveShowRetention(db: Db, podcastId: string, days: unknown) {
  const n = checkDays(days, true);
  await db.query(`UPDATE podcasts SET original_retention_days = $2 WHERE id = $1`, [podcastId, n]);
  return showRetention(db, podcastId);
}

interface Candidate { job_id: string; podcast_id: string; original_media_id: string; public_path: string; bytes: string | null }

/** Originals whose retention period has passed and that can safely go. */
async function dueOriginals(q: Queryable): Promise<Candidate[]> {
  const { rows } = await q.query<Candidate>(
    `SELECT j.id AS job_id, j.podcast_id, j.original_media_id, m.public_path, m.bytes::text AS bytes
       FROM auphonic_jobs j
       JOIN podcasts p ON p.id = j.podcast_id
       CROSS JOIN site_settings s
       JOIN media_files m ON m.id = j.original_media_id AND m.status = 'done'
      WHERE j.status = 'done'
        AND j.finished_at < now() - make_interval(days => NULLIF(COALESCE(p.original_retention_days, s.original_retention_days), 0))
        AND j.id = (SELECT l.id FROM auphonic_jobs l WHERE l.episode_id = j.episode_id ORDER BY l.created_at DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM auphonic_jobs a WHERE a.episode_id = j.episode_id AND a.status IN ('starting', 'processing', 'importing'))
        AND NOT EXISTS (SELECT 1 FROM episodes e WHERE e.enclosure_media_id = j.original_media_id)`);
  return rows;
}

/** Uploads never used anywhere, as cleanupUploads will remove them (counted for the preview). */
async function unusedUploads(q: Queryable): Promise<{ files: number; bytes: number }> {
  const { rows } = await q.query<{ podcast_id: string; public_path: string; bytes: string | null }>(
    `SELECT podcast_id, public_path, bytes::text AS bytes FROM media_files
      WHERE original_url IS NULL AND status = 'done' AND public_path IS NOT NULL AND created_at < now() - interval '2 days'`);
  let files = 0;
  let bytes = 0;
  for (const r of rows) {
    if (await isReferenced(q, r.podcast_id, r.public_path)) continue;
    files++;
    bytes += Number(r.bytes ?? 0);
  }
  return { files, bytes };
}

/** What would be freed now, without deleting anything. */
export async function cleanupPreview(q: Queryable) {
  const due = await dueOriginals(q);
  const { rows } = await q.query<{ files: string; bytes: string }>(
    `SELECT count(DISTINCT j.original_media_id)::text AS files, coalesce(sum(m.bytes), 0)::text AS bytes
       FROM auphonic_jobs j JOIN media_files m ON m.id = j.original_media_id AND m.status = 'done'
      WHERE j.status = 'done' AND j.id = (SELECT l.id FROM auphonic_jobs l WHERE l.episode_id = j.episode_id ORDER BY l.created_at DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM episodes e WHERE e.enclosure_media_id = j.original_media_id)`);
  return {
    due: { files: new Set(due.map((d) => d.original_media_id)).size, bytes: due.reduce((a, d) => a + Number(d.bytes ?? 0), 0) },
    kept: { files: Number(rows[0]?.files ?? 0), bytes: Number(rows[0]?.bytes ?? 0) },
    unused: await unusedUploads(q),
  };
}

/** Delete the originals that are due. Returns how many files and bytes were freed. */
export async function cleanupOriginals(db: Db, config: Config, log?: (m: string) => void): Promise<{ files: number; bytes: number }> {
  // Not while media is being moved between storages.
  if (await maybeOne(db, `SELECT 1 FROM storage_moves WHERE status IN ('queued', 'running')`)) return { files: 0, bytes: 0 };
  const due = await dueOriginals(db);
  const byShow = new Map<string, Candidate[]>();
  for (const c of due) byShow.set(c.podcast_id, [...(byShow.get(c.podcast_id) ?? []), c]);
  let files = 0;
  let bytes = 0;
  for (const [podcastId, list] of byShow) {
    const ids = [...new Set(list.map((c) => c.original_media_id))];
    // Let go of the reprocess link first: isReferenced treats the latest job's original as in use.
    await db.query(`UPDATE auphonic_jobs SET original_media_id = NULL, original_deleted_at = now() WHERE original_media_id::text IN (SELECT json_array_elements_text($1::json))`, [JSON.stringify(ids)]);
    const n = await pruneMedia(db, config, podcastId, list.map((c) => c.public_path), log);
    if (n) {
      files += n;
      bytes += list.reduce((a, c) => a + Number(c.bytes ?? 0), 0);
    }
  }
  if (files) log?.(`storage cleanup: deleted ${files} original${files === 1 ? '' : 's'} of processed episodes`);
  return { files, bytes };
}
