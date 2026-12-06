import { describe, expect, it } from 'vitest'
import { audioFilter, audioMix, ffmpegArgs, type AudioMix } from './exporting'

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

describe('audio mix', () => {
  const base = { w: 1920, h: 1280, fps: 12 }
  const clip = { file: 'D:/p/Audio/a.wav', offset: 0, duration: 3, gain: 1, channels: 2 }
  it('keeps clips inside the range and makes them range-relative', () => {
    // Shot export starting at 10 s, 4 s long.
    const m = audioMix(
      [
        { ...clip, start: 11 }, // fully inside, starts 1 s in
        { ...clip, start: 8.5 }, // started 1.5 s before the range: cut the head
        { ...clip, start: 13 }, // runs past the end: cut the tail
        { ...clip, start: 2 }, // before the range
        { ...clip, start: 14 }, // starts exactly at the end
        { ...clip, start: 11, gain: 0 } // silent
      ],
      10,
      4
    )
    expect(m.duration).toBe(4)
    expect(m.inputs).toEqual([
      { ...clip, offset: 0, duration: 3, delay: 1 },
      { ...clip, offset: 1.5, duration: 1.5, delay: 0 },
      { ...clip, offset: 0, duration: 1, delay: 3 }
    ])
  })
  it('respects the clip offset into the file', () => {
    const m = audioMix([{ ...clip, start: 0, offset: 2, duration: 5 }], 1, 10)
    expect(m.inputs[0]).toMatchObject({ offset: 3, duration: 4, delay: 0 })
  })
  it('mixes over exactly the video length of silence', () => {
    const mix: AudioMix = { duration: 2.5, inputs: [{ file: 'a.wav', offset: 0.5, duration: 1, delay: 0.25, gain: 0.8, channels: 1 }] }
    const f = audioFilter(mix, 1)
    expect(f).toContain('anullsrc=r=48000:cl=stereo,atrim=duration=2.5[base]')
    expect(f).toContain('[1:a]atrim=start=0.5:duration=1,asetpts=PTS-STARTPTS,pan=stereo|c0=c0|c1=c0,')
    expect(f).toContain('volume=0.8,adelay=delays=12000S:all=1[a0]')
    expect(f).toContain('[base][a0]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.89:attack=2:release=100:level=0,atrim=duration=2.5[aout]')
  })
  it('MP4 gets AAC, MOV gets PCM, both mapped after the stdin video', () => {
    const audio: AudioMix = { duration: 2, inputs: [{ file: 'D:/p/Audio/a.wav', offset: 0, duration: 1, delay: 0, gain: 1, channels: 2 }] }
    const mp4 = ffmpegArgs({ ...base, kind: 'mp4', out: 'a.mp4', audio })
    const j = mp4.join(' ')
    expect(j).toContain('-i pipe:0 -i D:/p/Audio/a.wav -filter_complex')
    expect(j).toContain('-map 0:v -map [aout] -c:a aac -b:a 256k')
    expect(mp4.at(-1)).toBe('a.mp4')
    const mov = ffmpegArgs({ ...base, kind: 'prores', out: 'a.mov', audio }).join(' ')
    expect(mov).toContain('-map [aout] -c:a pcm_s16le')
  })
  it('no audio inputs = video only; image sequences never get audio', () => {
    expect(ffmpegArgs({ ...base, kind: 'mp4', out: 'a.mp4', audio: { duration: 2, inputs: [] } }).join(' ')).not.toContain('-filter_complex')
    const audio: AudioMix = { duration: 2, inputs: [{ file: 'a.wav', offset: 0, duration: 1, delay: 0, gain: 1, channels: 2 }] }
    expect(ffmpegArgs({ ...base, kind: 'png', out: 'D:/o', audio }).join(' ')).not.toContain('a.wav')
  })
  it('WAV job: audio only, does not read stdin', () => {
    const audio: AudioMix = { duration: 2, inputs: [{ file: 'a.wav', offset: 0, duration: 1, delay: 0, gain: 1, channels: 2 }] }
    const a = ffmpegArgs({ ...base, kind: 'wav', out: 'D:/o/Audio.wav', audio })
    expect(a).toContain('-nostdin')
    expect(a).not.toContain('pipe:0')
    expect(a.join(' ')).toContain('-i a.wav -filter_complex anullsrc')
    expect(a.join(' ')).toContain('[0:a]atrim')
    expect(a.slice(-3)).toEqual(['-c:a', 'pcm_s16le', 'D:/o/Audio.wav'])
  })
})
