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
