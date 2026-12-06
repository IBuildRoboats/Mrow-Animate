import { describe, expect, it } from 'vitest'
import { chooseLane, clipsOverlap, formatDuration, isAudioPath, needsTranscode, parseProbe } from './audio'

const WAV = `Input #0, wav, from 'tone.wav':
  Duration: 00:00:03.00, bitrate: 705 kb/s
  Stream #0:0: Audio: pcm_s16le ([1][0][0][0] / 0x0001), 44100 Hz, 1 channels, s16, 705 kb/s
At least one output file must be specified`

const MP4 = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 1200 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080, 1000 kb/s, 24 fps (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s (default)`

const SILENT = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'silent.mp4':
  Duration: 00:00:02.00, start: 0.000000, bitrate: 50 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 320x240, 24 fps (default)`

const MP3_ART = `Input #0, mp3, from 'song.mp3':
  Duration: 00:00:10.04, start: 0.025057, bitrate: 192 kb/s
  Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp, 192 kb/s
  Stream #0:1: Video: mjpeg (Baseline), yuvj420p, 500x500, 90k tbr, 90k tbn (attached pic)`

describe('parseProbe', () => {
  it('reads duration, audio codec and video streams', () => {
    expect(parseProbe(WAV)).toEqual({ duration: 3, audioCodec: 'pcm_s16le', hasVideo: false, unreadable: false })
    expect(parseProbe(MP4)).toMatchObject({ duration: 62.5, audioCodec: 'aac', hasVideo: true })
    expect(parseProbe(SILENT)).toMatchObject({ audioCodec: null, hasVideo: true })
    expect(parseProbe(MP3_ART)).toMatchObject({ audioCodec: 'mp3', hasVideo: false })
    expect(parseProbe("x.txt: Invalid data found when processing input").unreadable).toBe(true)
  })
  it('copies what Chromium plays, converts the rest', () => {
    expect(needsTranscode('a.wav', parseProbe(WAV))).toBe(false)
    expect(needsTranscode('a.mp3', parseProbe(MP3_ART))).toBe(false)
    expect(needsTranscode('clip.mp4', parseProbe(MP4))).toBe(true)
    expect(needsTranscode('a.aiff', { duration: 1, audioCodec: 'pcm_s16be', hasVideo: false, unreadable: false })).toBe(true)
    expect(needsTranscode('a.wav', { duration: 1, audioCodec: 'adpcm_ms', hasVideo: false, unreadable: false })).toBe(true)
  })
  it('accepts audio and video containers', () => {
    expect(isAudioPath('C:/x/Line 1.WAV')).toBe(true)
    expect(isAudioPath('C:/x/take.mov')).toBe(true)
    expect(isAudioPath('C:/x/frame.jpg')).toBe(false)
  })
})

describe('chooseLane', () => {
  const lanes = [{ id: 'A' }, { id: 'B' }, { id: 'C' }]
  const clips = [
    { laneId: 'A', start: 0, duration: 2 },
    { laneId: 'B', start: 1, duration: 2 }
  ]
  it('uses the dropped lane when free there (touching clips are fine)', () => {
    expect(chooseLane(lanes, clips, 'A', 2, 1)).toBe('A')
    expect(clipsOverlap({ start: 0, duration: 2 }, { start: 2, duration: 1 })).toBe(false)
  })
  it('falls to the next free lane below, then null (= new lane)', () => {
    expect(chooseLane(lanes, clips, 'A', 1.5, 1)).toBe('C')
    expect(chooseLane(lanes, [...clips, { laneId: 'C', start: 0, duration: 9 }], 'A', 1.5, 1)).toBeNull()
    // Never goes up.
    expect(chooseLane(lanes, [...clips, { laneId: 'C', start: 0, duration: 9 }], 'C', 5, 1)).toBeNull()
  })
})

describe('formatDuration', () => {
  it('m:ss.s', () => {
    expect(formatDuration(3)).toBe('0:03.0')
    expect(formatDuration(65.34)).toBe('1:05.3')
  })
})
