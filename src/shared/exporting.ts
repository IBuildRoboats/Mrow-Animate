/** Export job description shared by the renderer (which composites frames) and main (which runs ffmpeg). */

export type EncodeKind = 'mp4' | 'prores' | 'png' | 'jpeg'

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
}

export const SEQ_DIGITS = 5

export function sequencePattern(job: EncodeJob): { prefix: string; ext: string } {
  return { prefix: `${job.name ?? 'frame'}_`, ext: job.kind === 'jpeg' ? '.jpg' : '.png' }
}

/** ffmpeg command line for a job (input: raw top-down RGBA frames on stdin). */
export function ffmpegArgs(job: EncodeJob): string[] {
  const input = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${job.w}x${job.h}`, '-framerate', String(job.fps), '-i', 'pipe:0']
  switch (job.kind) {
    case 'mp4':
      return [
        ...input,
        '-c:v', 'libx264', '-preset', 'medium', '-crf', String(job.quality ?? 18),
        '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
        '-movflags', '+faststart', job.out
      ]
    case 'prores':
      return [...input, '-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le', job.out]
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
