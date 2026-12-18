/**
 * Speech to text on this server with whisper.cpp (the whisper-cli program) and ggml model files kept in
 * the data folder. Nothing is sent to an outside service; the only download is the model file itself.
 */
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Config } from '../config.js';

export class TranscribeError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export interface ModelInfo { id: string; label: string; english: boolean; mb: number; ramGb: number; note: string }

/** What's offered. Sizes are the ggml file; RAM is what a run needs beyond that, roughly. */
export const MODELS: ModelInfo[] = [
  { id: 'tiny.en', label: 'Tiny (English)', english: true, mb: 75, ramGb: 0.4, note: 'Fastest, rough on names and accents' },
  { id: 'base.en', label: 'Base (English)', english: true, mb: 142, ramGb: 0.5, note: 'Fast; fine for clear speech' },
  { id: 'small.en', label: 'Small (English)', english: true, mb: 466, ramGb: 1, note: 'Good accuracy; about 2 to 3 times real time on 4 cores' },
  { id: 'medium.en', label: 'Medium (English)', english: true, mb: 1500, ramGb: 2.6, note: 'Best English accuracy; needs about 8 cores' },
  { id: 'tiny', label: 'Tiny (any language)', english: false, mb: 75, ramGb: 0.4, note: 'Fastest, rough' },
  { id: 'base', label: 'Base (any language)', english: false, mb: 142, ramGb: 0.5, note: 'Fast; fine for clear speech' },
  { id: 'small', label: 'Small (any language)', english: false, mb: 466, ramGb: 1, note: 'Good accuracy' },
  { id: 'large-v3-turbo-q5_0', label: 'Large turbo (any language)', english: false, mb: 574, ramGb: 2, note: 'Near-large accuracy at about the speed of Small; best for other languages' },
];
export const modelInfo = (id: string) => MODELS.find((m) => m.id === id);

export const whisperBin = () => process.env.WHISPER_BIN || 'whisper-cli';
export const modelDir = (config: Config) => process.env.WHISPER_DIR || path.join(path.dirname(path.resolve(config.mediaDir)), 'whisper');
export const modelFile = (config: Config, id: string) => path.join(modelDir(config), `ggml-${id}.bin`);
const modelUrl = (id: string) => `${(process.env.WHISPER_MODEL_URL || 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main').replace(/\/+$/, '')}/ggml-${id}.bin`;

function exec(bin: string, args: string[], onErr?: (chunk: string) => void): Promise<{ code: number; stderr: string; stdout: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d: Buffer) => { stdout = (stdout + d.toString()).slice(-50_000); });
    p.stderr.on('data', (d: Buffer) => { const s = d.toString(); stderr = (stderr + s).slice(-50_000); onErr?.(s); });
    p.on('error', (e) => reject(new TranscribeError(`Couldn’t run ${bin}: ${e.message}`)));
    p.on('close', (code) => resolve({ code: code ?? -1, stderr, stdout }));
  });
}

export interface WhisperStatus { ok: boolean; version: string | null; cpus: number; memGb: number }
let found: Promise<WhisperStatus> | null = null;
/** Whether whisper-cli can be run here. */
export function whisperStatus(refresh = false): Promise<WhisperStatus> {
  if (!found || refresh) {
    found = (async () => {
      const base = { cpus: os.availableParallelism(), memGb: Math.round(os.totalmem() / 2 ** 30) };
      try {
        const r = await exec(whisperBin(), ['--help']);
        const ok = r.code === 0 || /usage:/i.test(r.stderr + r.stdout);
        return { ok, version: null, ...base };
      } catch {
        return { ok: false, version: null, ...base };
      }
    })();
  }
  return found;
}

export async function installedModels(config: Config): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const m of MODELS) {
    try {
      const s = await stat(modelFile(config, m.id));
      if (s.isFile() && s.size > 0) out[m.id] = s.size;
    } catch { /* not downloaded */ }
  }
  return out;
}

// ───────────── model downloads ─────────────

export interface Download { model: string; bytes: number; total: number | null; error: string | null; done: boolean }
const downloads = new Map<string, Download>();
export const downloadStatus = () => [...downloads.values()];

/** Download a model into the data folder. One at a time per model; progress is read with downloadStatus(). */
export function startModelDownload(config: Config, id: string): Download {
  if (!modelInfo(id)) throw new TranscribeError('Unknown model');
  const running = downloads.get(id);
  if (running && !running.done && !running.error) return running;
  const d: Download = { model: id, bytes: 0, total: null, error: null, done: false };
  downloads.set(id, d);
  void (async () => {
    const dest = modelFile(config, id);
    const tmp = `${dest}.part`;
    try {
      await mkdir(path.dirname(dest), { recursive: true });
      const host = new URL(modelUrl(id)).host;
      const res = await fetch(modelUrl(id), { redirect: 'follow' }).catch((e: Error) => {
        throw new TranscribeError(`Couldn’t reach ${host} (${(e.cause as Error | undefined)?.message ?? e.message}). Check that this server can reach it.`);
      });
      if (!res.ok || !res.body) throw new TranscribeError(`The model download failed (HTTP ${res.status}). Check that this server can reach ${host}.`);
      d.total = Number(res.headers.get('content-length')) || null;
      const src = Readable.fromWeb(res.body as never);
      src.on('data', (c: Buffer) => { d.bytes += c.length; });
      await pipeline(src, createWriteStream(tmp));
      if (d.bytes < 10_000) throw new TranscribeError('The model download was too small to be a model file');
      await rename(tmp, dest);
      d.done = true;
    } catch (e) {
      d.error = (e as Error).message;
      await rm(tmp, { force: true });
    }
  })();
  return d;
}

export async function deleteModel(config: Config, id: string): Promise<void> {
  if (!modelInfo(id)) throw new TranscribeError('Unknown model');
  await rm(modelFile(config, id), { force: true });
  downloads.delete(id);
}

// ───────────── running whisper ─────────────

/** "en-US" → "en"; whisper takes a two-letter code or "auto". Anything unusable is "auto". */
export function whisperLanguage(lang: string | null | undefined): string {
  const l = (lang ?? '').trim().toLowerCase();
  if (!l || l === 'auto') return 'auto';
  const m = /^([a-z]{2,3})(?:[-_]|$)/.exec(l);
  return m ? m[1]! : 'auto';
}

/** Audio as the 16 kHz mono WAV whisper reads. */
export async function toWav(input: string, output: string): Promise<void> {
  const r = await exec('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output]);
  if (r.code !== 0) throw new TranscribeError('That file isn’t audio ffmpeg can read');
}

export interface Transcribed { srt: string; cues: number; words: number; language: string }

/** Cues that are only a sound note ("[BLANK_AUDIO]", "(music)") say nothing a reader needs. */
const SOUND_NOTE = /^\s*[[(*♪][^\])*]*[\])*♪]?\s*$/;

/** Clean whisper's SRT: drop sound-note cues, collapse spaces, number what remains. */
export function cleanSrt(srt: string): { srt: string; cues: number; words: number } {
  const blocks = srt.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n{2,}/);
  const out: string[] = [];
  let words = 0;
  for (const b of blocks) {
    const lines = b.trim().split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const text = lines.slice(i + 1).join(' ').replace(/\s+/g, ' ').trim();
    if (!text || SOUND_NOTE.test(text)) continue;
    words += text.split(' ').length;
    out.push(`${out.length + 1}\n${lines[i]!.trim()}\n${text}`);
  }
  return { srt: out.length ? out.join('\n\n') + '\n' : '', cues: out.length, words };
}

/**
 * Transcribe an audio file. `onProgress` gets 0-100. Returns the SRT text; the other formats are made from it.
 */
export async function transcribeFile(config: Config, input: string, work: string, o: { model: string; language: string; threads: number }, onProgress: (pct: number) => void): Promise<Transcribed> {
  if (!(await whisperStatus()).ok) throw new TranscribeError('whisper isn’t installed on this server. Update PodSovereign (the update installs it).');
  const model = modelFile(config, o.model);
  try {
    await stat(model);
  } catch {
    throw new TranscribeError(`The ${modelInfo(o.model)?.label ?? o.model} model isn’t downloaded yet. Download it in Site settings → Audio processing.`);
  }
  const info = modelInfo(o.model);
  const lang = info?.english ? 'en' : o.language;
  const wav = `${work}.wav`;
  try {
    await toWav(input, wav);
    onProgress(1);
    const args = ['-m', model, '-f', wav, '-l', lang, '-t', String(o.threads), '-osrt', '-of', work, '-ml', '84', '-sow', '-pp', '-np'];
    const r = await exec(whisperBin(), args, (s) => {
      for (const m of s.matchAll(/progress\s*=\s*(\d+)%/g)) onProgress(Math.min(99, Math.max(1, Number(m[1]))));
    });
    if (r.code !== 0) throw new TranscribeError(`whisper stopped with an error: ${r.stderr.trim().split('\n').slice(-2).join(' ').slice(0, 300) || `exit code ${r.code}`}`);
    const raw = await readFile(`${work}.srt`, 'utf8').catch(() => '');
    const c = cleanSrt(raw);
    if (!c.cues) throw new TranscribeError('No speech was found in this audio');
    const detected = lang === 'auto' ? (/auto-detected language:\s*([a-z]{2,3})/i.exec(r.stderr)?.[1]?.toLowerCase() ?? 'auto') : lang;
    return { ...c, language: detected };
  } finally {
    await rm(wav, { force: true });
    await rm(`${work}.srt`, { force: true });
  }
}
