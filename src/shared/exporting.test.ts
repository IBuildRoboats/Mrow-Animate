import { describe, expect, it } from 'vitest'
import { ffmpegArgs } from './exporting'

describe('ffmpegArgs', () => {
  const base = { w: 1920, h: 1280, fps: 12 }
  it('reads raw RGBA from stdin at the project fps', () => {
    const a = ffmpegArgs({ ...base, kind: 'mp4', out: 'D:/x/a.mp4' })
    expect(a.join(' ')).toContain('-f rawvideo -pix_fmt rgba -s 1920x1280 -framerate 12 -i pipe:0')
    expect(a.join(' ')).toContain('-c:v libx264')
    expect(a.at(-1)).toBe('D:/x/a.mp4')
  })
  it('ProRes 422 HQ', () => {
    expect(ffmpegArgs({ ...base, kind: 'prores', out: 'a.mov' }).join(' ')).toContain('-c:v prores_ks -profile:v 3')
  })
  it('numbered image sequences, PNG alpha on request', () => {
    const png = ffmpegArgs({ ...base, kind: 'png', out: 'D:\\out\\', name: 'Track 1', alpha: true })
    expect(png.at(-1)).toBe('D:\\out/Track 1_%05d.png')
    expect(png.join(' ')).toContain('-pix_fmt rgba')
    const jpg = ffmpegArgs({ ...base, kind: 'jpeg', out: 'D:/o', name: 'S' })
    expect(jpg.at(-1)).toBe('D:/o/S_%05d.jpg')
    expect(jpg.join(' ')).toContain('-start_number 1')
  })
})
