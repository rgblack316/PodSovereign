/**
 * Audio processing on this server with ffmpeg: a rumble filter, noise
 * reduction, de-esser, compressor and two-pass loudness normalisation
 * (EBU R128), then MP3. Nothing leaves the machine. No cuts are made, so
 * chapter and transcript times stay valid.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export type AudioPreset = 'loudness' | 'voice' | 'studio' | 'custom';
/** 'ai' is a trained noise-suppression model (RNNoise); 'light' and 'strong' are FFT filters. */
export type Level = 'off' | 'light' | 'strong' | 'ai';
/** 'adaptive' follows the speaker's level, leaves pauses alone and gently gates them. */
export type Leveling = 'off' | 'gentle' | 'strong' | 'adaptive';

/** The RNNoise model used by the 'ai' noise option. */
export const RNNOISE_MODEL = fileURLToPath(new URL('./models/bd.rnnn', import.meta.url));

/** Constant-bitrate MP3 outputs. */
export type OutputFormat = '64-mono' | '128-mono' | '128-stereo' | '256-stereo';
export const FORMATS: Record<OutputFormat, { kbps: number; channels: 1 | 2; label: string }> = {
  '64-mono': { kbps: 64, channels: 1, label: '64 kbps mono' },
  '128-mono': { kbps: 128, channels: 1, label: '128 kbps mono' },
  '128-stereo': { kbps: 128, channels: 2, label: '128 kbps stereo' },
  '256-stereo': { kbps: 256, channels: 2, label: '256 kbps stereo' },
};
const FORMAT_IDS = Object.keys(FORMATS) as OutputFormat[];

export interface AudioOptions {
  /** The MP3 made: constant bitrate and channels. Applies to every preset. */
  format: OutputFormat;
  /** LUFS target, or 'auto': -16 for stereo output, -19 for mono. */
  loudness: 'auto' | number;
  noise: Level;
  leveling: Leveling;
  rumble: boolean;
  deess: boolean;
}

export const PRESETS: Record<Exclude<AudioPreset, 'custom'>, AudioOptions> = {
  loudness: { format: '128-stereo', loudness: 'auto', noise: 'off', leveling: 'off', rumble: false, deess: false },
  voice: { format: '128-stereo', loudness: 'auto', noise: 'light', leveling: 'gentle', rumble: true, deess: true },
  studio: { format: '128-stereo', loudness: 'auto', noise: 'ai', leveling: 'adaptive', rumble: true, deess: true },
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
    format: pick(o.format, FORMAT_IDS, base.format, 'Output'),
    loudness,
    noise: pick(o.noise, ['off', 'light', 'strong', 'ai'], base.noise, 'Noise reduction'),
    leveling: pick(o.leveling, ['off', 'gentle', 'strong', 'adaptive'], base.leveling, 'Leveling'),
    rumble: bool(o.rumble, base.rumble),
    deess: bool(o.deess, base.deess),
  };
}

/** The preset's steps; the output format is the show's own choice whatever the preset. */
export const optionsFor = (preset: AudioPreset, custom: AudioOptions): AudioOptions => ({ ...(preset === 'custom' ? custom : PRESETS[preset]), format: custom.format });

/** A file path as a filter option value: the characters that mean something to ffmpeg's filter syntax are escaped. */
const filterPath = (p: string) => p.replace(/[\\:',[\];=]/g, (c) => `\\${c}`);

/** The filters before loudness normalisation, in order. */
export function filterChain(o: AudioOptions): string[] {
  // Mono or stereo first, so every later step (and the loudness reading) sees what will be heard.
  const f: string[] = [`aformat=channel_layouts=${FORMATS[o.format].channels === 1 ? 'mono' : 'stereo'}`];
  if (o.rumble) f.push('highpass=f=80');
  if (o.noise === 'light') f.push('afftdn=nr=8:nf=-40');
  if (o.noise === 'strong') f.push('afftdn=nr=18:nf=-35:tn=1');
  if (o.noise === 'ai') f.push(`arnndn=m=${filterPath(RNNOISE_MODEL)}`);
  if (o.deess) f.push('deesser=i=0.3:m=0.5:f=0.5');
  if (o.leveling === 'gentle' || o.leveling === 'strong') f.push('acompressor=threshold=0.125:ratio=3:attack=20:release=250:makeup=2');
  if (o.leveling === 'strong') f.push('dynaudnorm=f=200:g=11:p=0.9:m=10');
  // Adaptive: a quick leveler that skips anything below -50 dB (so pauses aren't lifted), then a mild gate
  // (-12 dB at most) that tucks the pauses back down, then a light compressor. On a test with a loud and a quiet
  // speaker over hiss it cut the loud-to-quiet spread from 18 to 7 dB without raising the noise between words.
  if (o.leveling === 'adaptive') {
    f.push('dynaudnorm=f=150:g=11:p=0.95:m=15:t=0.003');
    f.push('agate=threshold=0.02:ratio=3:range=0.25:attack=10:release=400');
    f.push('acompressor=threshold=0.15:ratio=2:attack=20:release=250');
  }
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

interface FfmpegStatus { ok: boolean; version: string | null; /** The arnndn filter (AI noise removal) is built in. */ aiNoise: boolean }
let found: Promise<FfmpegStatus> | null = null;
/** Whether ffmpeg and ffprobe can be run here. */
export function ffmpegStatus(refresh = false): Promise<FfmpegStatus> {
  if (!found || refresh) {
    found = (async () => {
      try {
        const a = await run('ffmpeg', ['-hide_banner', '-version']);
        const b = await run('ffprobe', ['-hide_banner', '-version']);
        if (a.code !== 0 || b.code !== 0) return { ok: false, version: null, aiNoise: false };
        const filters = await run('ffmpeg', ['-hide_banner', '-filters']);
        return { ok: true, version: /ffmpeg version (\S+)/.exec(a.stdout)?.[1] ?? null, aiNoise: /\barnndn\b/.test(filters.stdout) };
      } catch {
        return { ok: false, version: null, aiNoise: false };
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

export interface LoudnessResult { inputLufs: number; outputLufs: number | null; target: number; truePeakDb: number | null; format: OutputFormat; cover: boolean }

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
export async function processFile(input: string, output: string, o: AudioOptions, onProgress: (pct: number) => void, cover?: string | null): Promise<LoudnessResult> {
  if (o.noise === 'ai' && !(await ffmpegStatus()).aiNoise) throw new AudioError('This ffmpeg has no AI noise removal (arnndn). Choose Light or Strong noise reduction, or update ffmpeg.');
  const probed = await probeAudio(input);
  const fmt = FORMATS[o.format];
  const target = o.loudness === 'auto' ? (fmt.channels === 1 ? -19 : -16) : o.loudness;
  const chain = filterChain(o);
  const progressOf = (from: number, to: number) => (line: string) => {
    const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
    if (!m) return;
    const sec = Number(m[1]) / 1_000_000;
    onProgress(Math.min(to, Math.round(from + (to - from) * Math.min(1, sec / probed.duration))));
  };
  const base = ['-nostdin', '-hide_banner', '-y', '-i', input];

  const ln = `loudnorm=I=${target}:TP=-1:LRA=11`;
  const pass1 = await run('ffmpeg', [...base, '-map', '0:a:0', '-vn', '-af', [...chain, `${ln}:print_format=json`].join(','), '-f', 'null', '-', '-progress', 'pipe:1', '-nostats'], progressOf(0, 48));
  if (pass1.code !== 0) throw new AudioError(`ffmpeg failed while measuring: ${lastLines(pass1.stderr)}`);
  const m = parseLoudnorm(pass1.stderr);
  const inputLufs = num(m.input_i);
  if (inputLufs === null || !Number.isFinite(inputLufs) || inputLufs < -70) throw new AudioError(o.noise === 'ai'
      ? 'The audio is silent after noise removal. AI noise removal keeps speech only, so a tone, music or silence ends up silent. Try Voice clean for this episode.'
      : 'The audio is silent, so there is nothing to level');
  const measured = `measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;

  // The cover is the second input: shrunk to at most 1400 px and stored as a JPEG, marked as the front cover.
  const encode = (withCover: boolean) => [
    ...base, ...(withCover ? ['-i', cover!] : []), '-map', '0:a:0', ...(withCover ? ['-map', '1:v:0'] : []), '-map_metadata', '0',
    '-af', [...chain, `${ln}:${measured}:print_format=json`].join(','),
    ...(withCover ? ['-c:v', 'mjpeg', '-q:v', '3', '-vf', "scale='min(1400,iw)':'min(1400,ih)':force_original_aspect_ratio=decrease,format=yuvj420p",
      '-disposition:v', 'attached_pic', '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)'] : ['-vn']),
    '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', `${fmt.kbps}k`, '-ac', String(fmt.channels), '-id3v2_version', '3', '-f', 'mp3', output, '-progress', 'pipe:1', '-nostats',
  ];
  let withCover = !!cover;
  let pass2 = await run('ffmpeg', encode(withCover), progressOf(50, 99));
  if (pass2.code !== 0 && withCover) {
    // A picture ffmpeg can't read must not stop the audio: try again without it.
    withCover = false;
    pass2 = await run('ffmpeg', encode(false), progressOf(50, 99));
  }
  if (pass2.code !== 0) throw new AudioError(`ffmpeg failed while processing: ${lastLines(pass2.stderr)}`);
  let after: Record<string, string> | null = null;
  try {
    after = parseLoudnorm(pass2.stderr);
  } catch { /* the result isn't essential */ }
  onProgress(100);
  return { inputLufs, outputLufs: num(after?.output_i), target, truePeakDb: num(after?.output_tp), format: o.format, cover: withCover };
}

const lastLines = (s: string) => s.trim().split('\n').slice(-3).join(' ').slice(0, 400);
