/** Export job description shared by the renderer (which composites frames) and main (which runs ffmpeg). */

/** 'wav' = audio only (the mix written next to a per-track export); it takes no frames. */
export type EncodeKind = 'mp4' | 'prores' | 'png' | 'jpeg' | 'wav'

export interface EncodeJob {
  kind: EncodeKind
  /** Video: output file. Image sequence: output folder. */
  out: string
  /** Image sequence file name stem, e.g. "Shot" -> Shot_00001.png. */
  name?: string
  w: number
  h: number
  fps: number
  /** mp4: x264 CRF (lower = better, 14..28). jpeg: ffmpeg -q:v (2 = best .. 10). */
  quality?: number
  /** png: keep the alpha channel (per-track exports). */
  alpha?: boolean
  /** mp4 / prores / wav: sound mixed under the picture (ignored for image sequences). */
  audio?: AudioMix
}

/** One clip's part of the export mix, already cut to the export range. */
export interface AudioInput {
  /** Absolute path of the sound file. */
  file: string
  /** Seconds into the file where the used part starts. */
  offset: number
  /** Seconds of the file used. */
  duration: number
  /** Seconds from the start of the export where it starts playing. */
  delay: number
  gain: number
  /** 1 = mono (played on both channels, like the timeline playback does). */
  channels: number
}

export interface AudioMix {
  inputs: AudioInput[]
  /** Length of the exported video, seconds: the mix is padded with silence / cut to exactly this. */
  duration: number
}

export interface MixClip {
  file: string
  /** Seconds on the project timeline. */
  start: number
  offset: number
  duration: number
  gain: number
  channels: number
}

/** Cuts clips to the export range [rangeStart, rangeStart + duration) (seconds) and makes them range-relative. */
export function audioMix(clips: MixClip[], rangeStart: number, duration: number): AudioMix {
  const inputs: AudioInput[] = []
  for (const c of clips) {
    if (c.gain <= 0 || c.duration <= 0) continue
    const s = c.start - rangeStart
    const e = Math.min(s + c.duration, duration)
    const cut = Math.max(0, -s)
    const delay = Math.max(0, s)
    if (e - delay <= 1e-4) continue
    inputs.push({ file: c.file, offset: c.offset + cut, duration: e - delay, delay, gain: c.gain, channels: c.channels })
  }
  return { inputs, duration }
}

export const AUDIO_RATE = 48000
const num = (n: number): string => String(Math.round(n * 1e6) / 1e6)

/**
 * -filter_complex graph mixing `mix.inputs` (ffmpeg inputs `first`, `first + 1`, …) over exactly
 * `mix.duration` seconds of stereo silence, output label [aout].
 */
export function audioFilter(mix: AudioMix, first: number): string {
  const parts = [`anullsrc=r=${AUDIO_RATE}:cl=stereo,atrim=duration=${num(mix.duration)}[base]`]
  mix.inputs.forEach((a, i) => {
    const chain = [
      `atrim=start=${num(a.offset)}:duration=${num(a.duration)}`,
      'asetpts=PTS-STARTPTS',
      // Mono → both channels at full level (ffmpeg's default upmix would put it 3 dB lower).
      ...(a.channels === 1 ? ['pan=stereo|c0=c0|c1=c0'] : []),
      `aformat=sample_fmts=fltp:sample_rates=${AUDIO_RATE}:channel_layouts=stereo`,
      `volume=${num(a.gain)}`,
      `adelay=delays=${Math.round(a.delay * AUDIO_RATE)}S:all=1`
    ]
    parts.push(`[${first + i}:a]${chain.join(',')}[a${i}]`)
  })
  const labels = ['[base]', ...mix.inputs.map((_, i) => `[a${i}]`)].join('')
  // Limiter just under full scale (like playback's, audio/audioBuffers.ts): lanes turned above 100% get louder
  // instead of clipping.
  parts.push(
    `${labels}amix=inputs=${mix.inputs.length + 1}:duration=first:dropout_transition=0:normalize=0,` +
      `alimiter=limit=0.89:attack=2:release=100:level=0,atrim=duration=${num(mix.duration)}[aout]`
  )
  return parts.join(';')
}

/** Extra arguments that add `job.audio` to a video encode (inputs after the stdin video), or [] for none. */
function audioArgs(job: EncodeJob, codec: string[]): { inputs: string[]; output: string[] } {
  if (!job.audio?.inputs.length) return { inputs: [], output: [] }
  return {
    inputs: job.audio.inputs.flatMap((a) => ['-i', a.file]),
    output: ['-filter_complex', audioFilter(job.audio, 1), '-map', '0:v', '-map', '[aout]', ...codec]
  }
}

export const SEQ_DIGITS = 5

export function sequencePattern(job: EncodeJob): { prefix: string; ext: string } {
  return { prefix: `${job.name ?? 'frame'}_`, ext: job.kind === 'jpeg' ? '.jpg' : '.png' }
}

/** ffmpeg command line for a job (input: raw top-down RGBA frames on stdin). */
export function ffmpegArgs(job: EncodeJob): string[] {
  const input = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${job.w}x${job.h}`, '-framerate', String(job.fps), '-i', 'pipe:0']
  switch (job.kind) {
    case 'mp4': {
      const audio = audioArgs(job, ['-c:a', 'aac', '-b:a', '256k'])
      return [
        ...input,
        ...audio.inputs,
        ...audio.output,
        '-c:v', 'libx264', '-preset', 'medium', '-crf', String(job.quality ?? 18),
        '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
        '-movflags', '+faststart', job.out
      ]
    }
    case 'prores': {
      const audio = audioArgs(job, ['-c:a', 'pcm_s16le'])
      return [...input, ...audio.inputs, ...audio.output, '-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le', job.out]
    }
    case 'wav': {
      const mix = job.audio ?? { inputs: [], duration: 0 }
      return [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        ...mix.inputs.flatMap((a) => ['-i', a.file]),
        '-filter_complex', audioFilter(mix, 0), '-map', '[aout]', '-c:a', 'pcm_s16le', job.out
      ]
    }
    case 'png':
    case 'jpeg': {
      const { prefix, ext } = sequencePattern(job)
      const pattern = `${job.out.replace(/[\\/]+$/, '')}/${prefix}%0${SEQ_DIGITS}d${ext}`
      const codec =
        job.kind === 'png'
          ? ['-c:v', 'png', '-pix_fmt', job.alpha ? 'rgba' : 'rgb24']
          : ['-c:v', 'mjpeg', '-q:v', String(job.quality ?? 2), '-pix_fmt', 'yuvj444p']
      return [...input, ...codec, '-start_number', '1', '-f', 'image2', pattern]
    }
  }
}
