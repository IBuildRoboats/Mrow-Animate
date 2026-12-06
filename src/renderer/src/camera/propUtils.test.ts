import { describe, expect, it } from 'vitest'
import type { CameraProperty } from '../../../shared/camera'
import {
  buildCapturePaths,
  clampCenter,
  focusStepUnits,
  isKelvinWb,
  isPresetModified,
  nearestOption,
  orderPresetKeys,
  parseBattery,
  planFocusSteps,
  presetChanges,
  presetSettingsFromProps,
  rangeOptions,
  sanitizeName,
  singleFormatOptions,
  stepOption,
  toRelative,
  zoomCrop
} from './propUtils'

const opts = (...v: string[]): { value: string; label: string }[] => v.map((x) => ({ value: x, label: x }))
const prop = (id: string, value: string, extra: Partial<CameraProperty> = {}): CameraProperty => ({
  id,
  label: id,
  group: 'exposure',
  value,
  options: opts('100', '200', '400'),
  readonly: false,
  ...extra
})

describe('stepOption', () => {
  it('steps and clamps', () => {
    expect(stepOption(prop('iso', '200'), 1)).toBe('400')
    expect(stepOption(prop('iso', '200'), -1)).toBe('100')
    expect(stepOption(prop('iso', '400'), 1)).toBeNull()
    expect(stepOption(prop('iso', '100'), -1)).toBeNull()
  })
  it('handles unknown current value and read-only', () => {
    expect(stepOption(prop('iso', '999'), 1)).toBe('100')
    expect(stepOption(prop('iso', '999'), -1)).toBe('400')
    expect(stepOption(prop('iso', '200', { readonly: true }), 1)).toBeNull()
    expect(stepOption(prop('iso', '200', { options: [] }), 1)).toBeNull()
  })
})

describe('rangeOptions / nearestOption', () => {
  it('builds ranges including both ends', () => {
    expect(rangeOptions(0, 10, 5).map((o) => o.value)).toEqual(['0', '5', '10'])
  })
  it('thins large ranges', () => {
    const r = rangeOptions(0, 1000, 1, 50)
    expect(r.length).toBeLessThanOrEqual(51)
    expect(r[0].value).toBe('0')
    expect(r[r.length - 1].value).toBe('1000')
  })
  it('handles zero step', () => {
    expect(rangeOptions(2800, 6500, 0, 10).length).toBeLessThanOrEqual(11)
  })
  it('nearest', () => {
    expect(nearestOption(opts('100', '200', '400'), 260)).toBe('200')
  })
})

describe('quality & wb helpers', () => {
  it('filters combined formats', () => {
    const q = prop('imageQuality', 'RAW', { options: [...opts('RAW', 'JPEG_L'), { value: 'RAW_L', label: 'RAW+L' }] })
    expect(singleFormatOptions(q).map((o) => o.value)).toEqual(['RAW', 'JPEG_L'])
  })
  it('detects kelvin wb', () => {
    expect(isKelvinWb(undefined)).toBe(true)
    expect(isKelvinWb(prop('whiteBalance', 'kelvin', { options: [] }))).toBe(true)
    expect(isKelvinWb(prop('whiteBalance', '9', { options: [{ value: '9', label: 'Color Temp.' }] }))).toBe(true)
    expect(isKelvinWb(prop('whiteBalance', 'auto', { options: [{ value: 'auto', label: 'Auto' }] }))).toBe(false)
  })
})

describe('presets', () => {
  const props: CameraProperty[] = [
    prop('iso', '200'),
    prop('aperture', '8'),
    prop('imageQuality', 'RAW', { group: 'image' }),
    prop('pictureStyle', 'std', { group: 'image', options: opts('std', 'neutral') }),
    prop('battery', '80%', { group: 'other', readonly: true, options: [] }),
    prop('afMode', 'one', { group: 'focus' }),
    prop('whiteBalance', 'kelvin', { options: opts('auto', 'kelvin') }),
    prop('colorTemp', '5200', { options: opts('5000', '5200') })
  ]
  it('collects exposure/image values, excluding quality and read-only', () => {
    const s = presetSettingsFromProps(props)
    expect(s).toEqual({ iso: '200', aperture: '8', pictureStyle: 'std', whiteBalance: 'kelvin', colorTemp: '5200' })
  })
  it('detects modifications only on keys the preset defines and the camera has', () => {
    expect(isPresetModified({ settings: {} }, props)).toBe(false)
    expect(isPresetModified({ settings: { iso: '200', unknown: 'x' } }, props)).toBe(false)
    expect(isPresetModified({ settings: { iso: '400' } }, props)).toBe(true)
    expect(isPresetModified(null, props)).toBe(false)
  })
  it('orders mode switches first and kelvin last', () => {
    expect(orderPresetKeys(['colorTemp', 'iso', 'whiteBalance', 'exposureMode'])).toEqual([
      'whiteBalance',
      'exposureMode',
      'iso',
      'colorTemp'
    ])
  })
  it('computes changes to send', () => {
    const preset = {
      id: 'p',
      name: 'P',
      color: '#fff',
      settings: { colorTemp: '5000', iso: '200', whiteBalance: 'auto', aperture: 'bogus', battery: '1' }
    }
    expect(presetChanges(preset, props)).toEqual([
      { id: 'whiteBalance', value: 'auto' },
      { id: 'colorTemp', value: '5000' }
    ])
  })
})

describe('capture paths', () => {
  it('sanitizes names', () => {
    expect(sanitizeName('Shot 1')).toBe('Shot 1')
    expect(sanitizeName('a/b:c*?')).toBe('a_b_c__')
    expect(sanitizeName('  dots... ')).toBe('dots')
    expect(sanitizeName('')).toBe('Untitled')
    expect(sanitizeName('CON')).toBe('CON_')
  })
  it('builds paths', () => {
    const p = buildCapturePaths({ projectDir: 'D:\\Proj\\', shotName: 'Shot 3', trackName: 'Track 1', counter: 12, assetId: 'abc' })
    expect(p).toEqual({
      dir: 'D:/Proj/Shot 3/Track 1',
      baseName: 'F00012',
      previewPath: 'D:/Proj/.mrow/previews/abc.jpg',
      thumbPath: 'D:/Proj/.mrow/thumbs/abc.jpg'
    })
  })
  it('relativizes', () => {
    expect(toRelative('D:\\Proj', 'D:\\Proj\\Shot 3\\Track 1\\F00012.CR3')).toBe('Shot 3/Track 1/F00012.CR3')
    expect(toRelative('D:/Proj', 'd:/proj/.mrow/thumbs/a.jpg')).toBe('.mrow/thumbs/a.jpg')
    expect(toRelative('D:/Proj', 'E:/other/x.jpg')).toBe('E:/other/x.jpg')
  })
})

describe('focus steps', () => {
  it('units', () => {
    expect(focusStepUnits(-3)).toBe(-25)
    expect(focusStepUnits(2)).toBe(5)
    expect(focusStepUnits(-1)).toBe(-1)
  })
  it('plans greedy step sequences that sum to the difference', () => {
    const plan = planFocusSteps(-37)
    expect(plan).toEqual([-3, -2, -2, -1, -1])
    expect(plan.reduce((a, s) => a + focusStepUnits(s), 0)).toBe(-37)
    expect(planFocusSteps(0)).toEqual([])
  })
})

describe('zoom', () => {
  it('clamps centers so the crop stays inside the frame', () => {
    expect(clampCenter({ x: 0, y: 1 }, 5)).toEqual({ x: 0.1, y: 0.9 })
    expect(clampCenter({ x: 0.2, y: 1.3 }, 1)).toEqual({ x: 0.2, y: 1 })
  })
  it('crops', () => {
    expect(zoomCrop(1000, 500, 5, { x: 0.5, y: 0.5 })).toEqual({ sx: 400, sy: 200, sw: 200, sh: 100 })
    expect(zoomCrop(1000, 500, 10, { x: 1, y: 0 })).toEqual({ sx: 900, sy: 0, sw: 100, sh: 50 })
  })
})

describe('parseBattery', () => {
  it('reads percentages, AC and level words', () => {
    expect(parseBattery('75%')).toEqual({ level: 75, ac: false, text: '75%', status: 'ok' })
    expect(parseBattery('25')).toMatchObject({ level: 25, text: '25%', status: 'low' })
    expect(parseBattery('10%')).toMatchObject({ status: 'critical' })
    expect(parseBattery('26%')).toMatchObject({ status: 'ok' })
    expect(parseBattery('AC')).toEqual({ level: null, ac: true, text: 'AC', status: 'ok' })
    expect(parseBattery('LOW')).toMatchObject({ level: 10, text: 'Low', status: 'critical' })
    expect(parseBattery('Half')).toMatchObject({ level: 50, status: 'ok' })
    expect(parseBattery('140%')).toMatchObject({ level: 100 })
  })
  it('ignores unknown or missing values', () => {
    expect(parseBattery(undefined)).toBeNull()
    expect(parseBattery('')).toBeNull()
    expect(parseBattery('Undefined')).toBeNull()
    // libgphoto2's Canon EOS battery text for codes it doesn't know, and its divide-by-zero fallback.
    expect(parseBattery('Unknown value')).toBeNull()
    expect(parseBattery('Unknown')).toBeNull()
    expect(parseBattery('broken')).toBeNull()
  })
  it('reads the coarse Canon EOS levels the gphoto2 bridge reports', () => {
    expect(parseBattery('100%')).toMatchObject({ level: 100, status: 'ok' })
    expect(parseBattery('75%')).toMatchObject({ level: 75, status: 'ok' })
    expect(parseBattery('50%')).toMatchObject({ level: 50, status: 'ok' })
    expect(parseBattery('25%')).toMatchObject({ level: 25, status: 'low' })
    expect(parseBattery('Low')).toEqual({ level: 10, ac: false, text: 'Low', status: 'critical' })
    // Generic PTP 0..3 enum scaled by 33 in libgphoto2.
    expect(parseBattery('99%')).toMatchObject({ level: 99, status: 'ok' })
    expect(parseBattery('0%')).toMatchObject({ level: 0, status: 'critical' })
  })
})
