/**
 * Audio processing on this server with ffmpeg: a rumble filter, noise
 * reduction, de-esser, compressor and two-pass loudness normalisation
 * (EBU R128), then MP3. Nothing leaves the machine. No cuts are made, so
 * chapter and transcript times stay valid.
 */
import { spawn } from 'node:child_process';

export type AudioPreset = 'loudness' | 'voice' | 'custom';
export type Level = 'off' | 'light' | 'strong';
export type Leveling = 'off' | 'gentle' | 'strong';

export interface AudioOptions {
  /** LUFS target, or 'auto': -16 for stereo, -19 for mono. */
  loudness: 'auto' | number;
  noise: Level;
  leveling: Leveling;
  rumble: boolean;
  deess: boolean;
}

export const PRESETS: Record<Exclude<AudioPreset, 'custom'>, AudioOptions> = {
  loudness: { loudness: 'auto', noise: 'off', leveling: 'off', rumble: false, deess: false },
  voice: { loudness: 'auto', noise: 'light', leveling: 'gentle', rumble: true, deess: true },
};
export const DEFAULT_CUSTOM: AudioOptions = { ...PRESETS.voice };

export class AudioError extends Error {}

/** Check and fill in custom options from a request; anything unknown is refused. */
export function cleanOptions(input: unknown, base: AudioOptions = DEFAULT_CUSTOM): AudioOptions {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T, what: string): T => {
    if (v === undefined || v === null) return fallback;
    if (!allowed.includes(v as T)) throw new AudioError(`${what} must be one of: ${allowed.join(', ')}`);
    return v as T;
  };
  let loudness = base.loudness;
  if (o.loudness !== undefined && o.loudness !== null) {
    if (o.loudness === 'auto') loudness = 'auto';
    else if (typeof o.loudness === 'number' && o.loudness >= -30 && o.loudness <= -10) loudness = Math.round(o.loudness * 10) / 10;
    else throw new AudioError('Loudness target must be "auto" or a number from -30 to -10 LUFS');
  }
  const bool = (v: unknown, fb: boolean) => (v === undefined || v === null ? fb : v === true);
  return {
    loudness,
    noise: pick(o.noise, ['off', 'light', 'strong'], base.noise, 'Noise reduction'),
    leveling: pick(o.leveling, ['off', 'gentle', 'strong'], base.leveling, 'Leveling'),
    rumble: bool(o.rumble, base.rumble),
    deess: bool(o.deess, base.deess),
  };
}

export const optionsFor = (preset: AudioPreset, custom: AudioOptions): AudioOptions => (preset === 'custom' ? custom : PRESETS[preset]);

/** The filters before loudness normalisation, in order. */
export function filterChain(o: AudioOptions): string[] {
  const f: string[] = [];
  if (o.rumble) f.push('highpass=f=80');
  if (o.noise === 'light') f.push('afftdn=nr=8:nf=-40');
  if (o.noise === 'strong') f.push('afftdn=nr=18:nf=-35:tn=1');
  if (o.deess) f.push('deesser=i=0.3:m=0.5:f=0.5');
  if (o.leveling !== 'off') f.push('acompressor=threshold=0.125:ratio=3:attack=20:release=250:makeup=2');
  if (o.leveling === 'strong') f.push('dynaudnorm=f=200:g=11:p=0.9:m=10');
  return f;
}

// ───────────── running ffmpeg ─────────────

function run(bin: string, args: string[], onLine?: (line: string) => void): Promise<{ code: number; stderr: string; stdout: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';
    let buf = '';
    p.stdout.on('data', (d: Buffer) => {
      stdout += d.toString();
      if (stdout.length > 200_000) stdout = stdout.slice(-100_000);
      if (onLine) {
        buf += d.toString();
        const parts = buf.split('\n');
        buf = parts.pop() ?? '';
        for (const l of parts) onLine(l);
      }
    });
    p.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    p.on('error', (e) => reject(new AudioError(`Couldn’t run ${bin}: ${e.message}`)));
    p.on('close', (code) => resolve({ code: code ?? -1, stderr, stdout }));
  });
}

let found: Promise<{ ok: boolean; version: string | null }> | null = null;
/** Whether ffmpeg and ffprobe can be run here. */
export function ffmpegStatus(refresh = false): Promise<{ ok: boolean; version: string | null }> {
  if (!found || refresh) {
    found = (async () => {
      try {
        const a = await run('ffmpeg', ['-hide_banner', '-version']);
        const b = await run('ffprobe', ['-hide_banner', '-version']);
        if (a.code !== 0 || b.code !== 0) return { ok: false, version: null };
        return { ok: true, version: /ffmpeg version (\S+)/.exec(a.stdout)?.[1] ?? null };
      } catch {
        return { ok: false, version: null };
      }
    })();
  }
  return found;
}

export interface Probed { duration: number; channels: number }

export async function probeAudio(file: string): Promise<Probed> {
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels:format=duration', '-of', 'json', file]);
  if (r.code !== 0) throw new AudioError('That file isn’t audio ffmpeg can read');
  const j = JSON.parse(r.stdout) as { streams?: { channels?: number }[]; format?: { duration?: string } };
  const duration = Number(j.format?.duration);
  if (!j.streams?.length || !Number.isFinite(duration) || duration <= 0) throw new AudioError('That file has no audio ffmpeg can read');
  return { duration, channels: j.streams[0]!.channels ?? 2 };
}

export interface LoudnessResult { inputLufs: number; outputLufs: number | null; target: number; truePeakDb: number | null }

const num = (v: unknown) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

function parseLoudnorm(stderr: string): Record<string, string> {
  const m = /\{[^{}]*"input_i"[^{}]*\}/.exec(stderr);
  if (!m) throw new AudioError('ffmpeg didn’t report the loudness (is the audio silent?)');
  return JSON.parse(m[0]) as Record<string, string>;
}

/**
 * Process `input` into an MP3 at `output`. `onProgress` gets 0-100 across both passes.
 * Pass 1 measures the loudness; pass 2 applies the chain and a linear gain to reach the target.
 */
export async function processFile(input: string, output: string, o: AudioOptions, onProgress: (pct: number) => void): Promise<LoudnessResult> {
  const probed = await probeAudio(input);
  const target = o.loudness === 'auto' ? (probed.channels === 1 ? -19 : -16) : o.loudness;
  const chain = filterChain(o);
  const progressOf = (from: number, to: number) => (line: string) => {
    const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
    if (!m) return;
    const sec = Number(m[1]) / 1_000_000;
    onProgress(Math.min(to, Math.round(from + (to - from) * Math.min(1, sec / probed.duration))));
  };
  const base = ['-nostdin', '-hide_banner', '-y', '-i', input, '-map', '0:a:0', '-vn'];

  const ln = `loudnorm=I=${target}:TP=-1:LRA=11`;
  const pass1 = await run('ffmpeg', [...base, '-af', [...chain, `${ln}:print_format=json`].join(','), '-f', 'null', '-', '-progress', 'pipe:1', '-nostats'], progressOf(0, 48));
  if (pass1.code !== 0) throw new AudioError(`ffmpeg failed while measuring: ${lastLines(pass1.stderr)}`);
  const m = parseLoudnorm(pass1.stderr);
  const inputLufs = num(m.input_i);
  if (inputLufs === null || !Number.isFinite(inputLufs) || inputLufs < -70) throw new AudioError('The audio is silent, so there is nothing to level');
  const measured = `measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;

  const bitrate = probed.channels === 1 ? '96k' : '128k';
  const pass2 = await run('ffmpeg', [
    ...base, '-map_metadata', '0',
    '-af', [...chain, `${ln}:${measured}:print_format=json`].join(','),
    '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', bitrate, '-id3v2_version', '3', '-f', 'mp3', output, '-progress', 'pipe:1', '-nostats',
  ], progressOf(50, 99));
  if (pass2.code !== 0) throw new AudioError(`ffmpeg failed while processing: ${lastLines(pass2.stderr)}`);
  let after: Record<string, string> | null = null;
  try {
    after = parseLoudnorm(pass2.stderr);
  } catch { /* the result isn't essential */ }
  onProgress(100);
  return { inputLufs, outputLufs: num(after?.output_i), target, truePeakDb: num(after?.output_tp) };
}

const lastLines = (s: string) => s.trim().split('\n').slice(-3).join(' ').slice(0, 400);
