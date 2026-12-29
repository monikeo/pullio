import os from 'node:os';
import type { ChildProcess } from 'node:child_process';
import { vorbisArgs } from './audioEnhancement';

export interface MediaProbe { duration: number; hasAudio: boolean; hasVideo: boolean; channels: number }

/** Read duration and stream types from the text FFmpeg prints about an input file. */
export function parseMediaProbe(stderr: string): MediaProbe {
  const time = stderr.match(/Duration:\s*(\d+):(\d+):(\d+\.?\d*)/);
  const audio = stderr.match(/Stream #[^\n]*Audio:[^\n]*/)?.[0] || '';
  const layout = audio.match(/Hz,\s*([^,\n]+)/)?.[1]?.trim().toLowerCase() || '';
  const surround = layout.match(/^(\d+)\.(\d+)/);
  const channels = layout.startsWith('mono') ? 1 : layout.startsWith('stereo') ? 2 : surround ? Number(surround[1]) + Number(surround[2]) : Number(layout.match(/^(\d+) channels/)?.[1]) || 2;
  return {
    duration: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 0,
    hasAudio: Boolean(audio), channels,
    // Cover art inside an audio file is not a video track.
    hasVideo: (stderr.match(/Stream #[^\n]*Video:[^\n]*/g) || []).some((line) => !/attached pic/i.test(line)),
  };
}

/** Details that decide whether tracks can be copied, or decoded by the graphics chip, as they are. */
export interface MediaTracks {
  container: string; kbps: number; audioCodecs: string[];
  /** `plain`: the only video track, 8-bit 4:2:0, progressive and not rotated. */
  video: { codec: string; width: number; height: number; fps: number; plain: boolean } | null;
}

export function parseMediaTracks(stderr: string): MediaTracks {
  const videos = (stderr.match(/Stream #[^\n]*Video:[^\n]*/g) || []).filter((line) => !/attached pic/i.test(line));
  // "Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1], 4000 kb/s, 30 fps"
  const [, codec = '', pixels = '', flags = ''] = videos[0]?.match(/Video:\s*(\w+)(?:\s*\([^)]*\))*,\s*(\w+)(?:\(([^)]*)\))?/) || [];
  const size = videos[0]?.match(/,\s*(\d{2,5})x(\d{2,5})/);
  const rotated = [...stderr.matchAll(/rotation of (-?[\d.]+)/g)].some((match) => Number(match[1]) !== 0);
  return {
    container: stderr.match(/Input #0,\s*(\S+), from/)?.[1] || '',
    kbps: Number(stderr.match(/Duration:[^\n]*bitrate:\s*(\d+) kb\/s/)?.[1]) || 0,
    audioCodecs: [...stderr.matchAll(/Stream #[^\n]*Audio:\s*(\w+)/g)].map((match) => match[1]),
    video: size ? {
      codec, width: Number(size[1]), height: Number(size[2]), fps: Number(videos[0].match(/([\d.]+) fps/)?.[1]) || 30,
      plain: videos.length === 1 && pixels === 'yuv420p' && !/first/.test(flags) && !rotated,
    } : null,
  };
}

export const AUDIO_TARGETS = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus'];

/** Opus accepts at most 256 kbps per channel, so a mono file cannot use the 320 kbps preset as is. */
export function opusBitrate(bitrate: string, channels: number): string {
  return channels === 1 && parseInt(bitrate, 10) > 256 ? '256k' : bitrate;
}

function audioArgs(format: string, bitrate: string, channels: number): string[] {
  switch (format) {
    case 'mp3': return ['-c:a', 'libmp3lame', '-b:a', bitrate];
    case 'wav': return ['-c:a', 'pcm_s16le'];
    case 'flac': return ['-c:a', 'flac'];
    case 'ogg': return vorbisArgs(bitrate);
    case 'opus': return ['-c:a', 'libopus', '-b:a', opusBitrate(bitrate, channels)];
    default: return ['-c:a', 'aac', '-b:a', bitrate];
  }
}

/**
 * Keep frame sizes even and pixels 8-bit 4:2:0. H.264 and other encoders reject odd sizes, and
 * phones, browsers, and TVs do not play 10-bit or 4:4:4 H.264.
 */
function videoFilter(resolution?: string): string {
  const target = resolution?.match(/^(4320|2160|1440|1080|720|480|360)p$/)?.[1];
  // Cap the shorter side, so a portrait phone video at "1080p" stays 1080 × 1920. Never upscale.
  const scale = target
    ? `scale='if(gt(ih,iw),trunc(min(${target},iw)/2)*2,-2)':'if(gt(ih,iw),-2,trunc(min(${target},ih)/2)*2)'`
    : "scale='trunc(iw/2)*2':'trunc(ih/2)*2'";
  return `${scale},format=yuv420p`;
}

const H264 = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '22'];
const VIDEO_ENCODERS: Record<string, string[]> = {
  mp4: [...H264, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'],
  mov: [...H264, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'],
  mkv: [...H264, '-c:a', 'aac', '-b:a', '192k'],
  webm: ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '32', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-c:a', 'libopus', '-b:a', '128k'],
  avi: ['-c:v', 'mpeg4', '-q:v', '4', '-c:a', 'libmp3lame', '-b:a', '192k'],
  // Without a quality value FFmpeg uses 200 kbps here. FLV players also expect 44.1 kHz MP3.
  flv: ['-c:v', 'flv1', '-q:v', '5', '-c:a', 'libmp3lame', '-ar', '44100', '-b:a', '128k'],
  wmv: ['-c:v', 'wmv2', '-b:v', '2M', '-c:a', 'wmav2', '-b:a', '192k'],
};

/** FFmpeg output options for a converter job (everything between the input and the output path). */
export function buildConversionArgs(job: { targetFormat: string; audioBitrate?: string; qualityPreset?: string; videoResolution?: string }, probe: Pick<MediaProbe, 'channels'>): string[] {
  const format = job.targetFormat.toLowerCase();
  if (AUDIO_TARGETS.includes(format)) {
    const bitrate = job.audioBitrate || (/^\d+k$/.test(job.qualityPreset || '') ? job.qualityPreset! : '320k');
    return ['-vn', ...audioArgs(format, bitrate, probe.channels)];
  }
  if (format === 'gif') return ['-vf', "fps=15,scale='min(480,iw)':-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse"];
  return ['-vf', videoFilter(job.videoResolution), ...(VIDEO_ENCODERS[format] || VIDEO_ENCODERS.mp4)];
}

export type VideoMode = 'fast' | 'small';
export interface ConversionPlan { method: 'copy' | 'chip' | 'processor'; input: string[]; output: string[] }

/** H.264 encoders in Intel, NVIDIA and AMD graphics chips, set to look about as good as the processor's result. */
const CHIP_ENCODERS: Record<string, string[]> = {
  h264_qsv: ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', '23'],
  h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '0'],
  h264_amf: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '22', '-qp_p', '24', '-qp_b', '26'],
};

/** Finds the graphics chip by encoding a few frames, because an encoder is listed even when its chip is missing. */
export class VideoChip {
  private found: Promise<string | null> | null = null;
  private retryAt = 0;
  constructor(private readonly encodes: (args: string[]) => Promise<boolean>, private readonly clock: () => number = Date.now) {}

  encoder(): Promise<string | null> {
    // A busy computer can fail the test once, so "no chip" is checked again after a while.
    if (!this.found || this.retryAt && this.clock() >= this.retryAt) {
      this.retryAt = 0;
      this.found = this.detect().then((encoder) => { if (!encoder) this.retryAt = this.clock() + 10 * 60_000; return encoder; });
    }
    return this.found;
  }

  private async detect(): Promise<string | null> {
    for (const [encoder, settings] of Object.entries(CHIP_ENCODERS)) {
      if (await this.encodes(['-f', 'lavfi', '-i', 'color=s=640x360:r=30:d=0.4', '-vf', 'format=nv12', ...settings, '-f', 'null', '-']).catch(() => false)) return encoder;
    }
    return null;
  }
}

export const usesH264 = (format: string) => ['mp4', 'mov', 'mkv'].includes(format);

/** Tracks these outputs would contain anyway. Encoding them again costs time and quality. */
const FITTING_TRACKS: Record<string, { video: string[]; audio: string[] }> = {
  mp4: { video: ['h264'], audio: ['aac'] }, mov: { video: ['h264'], audio: ['aac'] }, mkv: { video: ['h264'], audio: ['aac'] },
  webm: { video: ['vp8', 'vp9'], audio: ['opus', 'vorbis'] },
};
/** Bits per pixel up to which a new encode would rarely make the file smaller. Web downloads are below it, camera files above. */
const COMPACT_BITS_PER_PIXEL = 0.1;

/**
 * Ways to make the requested file, quickest first. Every later one also works when an earlier one
 * fails, and the last one is the plain processor route that accepts anything FFmpeg can read.
 */
export function conversionPlans(job: Parameters<typeof buildConversionArgs>[0] & { videoMode?: VideoMode }, probe: Pick<MediaProbe, 'channels'> & { tracks?: MediaTracks }, chip: string | null = null): ConversionPlan[] {
  const format = job.targetFormat.toLowerCase();
  const processor: ConversionPlan = { method: 'processor', input: [], output: buildConversionArgs(job, probe) };
  const fast = job.videoMode === 'fast' && usesH264(format);
  if (fast) processor.output = processor.output.map((value, index, all) => (all[index - 1] === '-preset' ? 'veryfast' : value));
  const plans = [processor];
  const { video, audioCodecs = [], container = '', kbps = 0 } = probe.tracks || {};
  const limit = Number(job.videoResolution?.match(/^(\d+)p$/)?.[1]) || Infinity;
  const keepsPicture = Boolean(video?.plain) && Math.min(video!.width, video!.height) <= limit;

  if (fast && video && chip && CHIP_ENCODERS[chip]) {
    const settings = [...CHIP_ENCODERS[chip], ...VIDEO_ENCODERS[format].slice(H264.length)];
    plans.unshift({ method: 'chip', input: [], output: ['-vf', videoFilter(job.videoResolution).replace(/yuv420p$/, 'nv12'), ...settings] });
    // Intel can also decode and resize, so the frames never leave the chip.
    if (chip === 'h264_qsv' && video.plain && ['h264', 'hevc', 'vp9'].includes(video.codec) && video.width % 2 === 0 && video.height % 2 === 0) {
      const ratio = limit / Math.min(video.width, video.height); const resized = (side: number) => 2 * Math.round(side * ratio / 2);
      const resize = ratio < 1 ? ['-vf', `scale_qsv=w=${resized(video.width)}:h=${resized(video.height)}:mode=hq`] : [];
      plans.unshift({ method: 'chip', input: ['-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv'], output: [...resize, ...settings] });
    }
  }

  const fitting = FITTING_TRACKS[format];
  const compact = kbps > 0 && video && kbps * 1000 / (video.width * video.height * video.fps) <= COMPACT_BITS_PER_PIXEL;
  // Other containers can lack the timestamps a copy needs.
  if (fitting && keepsPicture && fitting.video.includes(video!.codec) && /\bmp4\b|\bmatroska\b/.test(container) && (fast || compact)) {
    const encoded = VIDEO_ENCODERS[format]; const rest = encoded.slice(encoded.indexOf('-c:a'));
    const audio = audioCodecs.every((codec) => fitting.audio.includes(codec)) ? ['-c:a', 'copy', ...rest.slice(4)] : rest;
    plans.unshift({ method: 'copy', input: [], output: ['-c:v', 'copy', ...audio] });
  }
  return plans;
}

/** Explain a failed conversion without FFmpeg internals or server file paths. */
export function conversionErrorMessage(stderr: string, probe: MediaProbe | null, target: string): string {
  if (/no space left on device|disk full/i.test(stderr)) return 'The server ran out of disk space. Free some space, then convert the file again.';
  if (probe && !probe.hasAudio && !probe.hasVideo) return 'This file could not be read as audio or video. It may be damaged or in a format FFmpeg does not support.';
  if (AUDIO_TARGETS.includes(target) && (probe && !probe.hasAudio || /matches no streams|does not contain any stream/i.test(stderr))) return 'This source does not contain a decodable audio track.';
  if (!AUDIO_TARGETS.includes(target) && probe && !probe.hasVideo) return 'This file has no video track. Choose an audio format instead.';
  if (/invalid data found|error while decoding|moov atom not found/i.test(stderr)) return 'The file is damaged or incomplete, so it could not be converted.';
  return 'The conversion did not finish. Try another output format or a lower resolution.';
}

/** Let the browser and other apps stay responsive while FFmpeg uses the processor. */
export function lowerPriority(child: ChildProcess) {
  try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
}
