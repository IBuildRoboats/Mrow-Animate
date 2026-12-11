import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const g = globalThis as unknown as { window: unknown }
  g.window = { addEventListener: () => undefined, removeEventListener: () => undefined, mrow: {} }
})

import { PROP, type CameraProperty } from '@shared/camera'
import { exposureSummary } from './scene'

const prop = (id: string, value: string, options: [string, string][] = []): CameraProperty => ({
  id,
  label: id,
  group: 'image',
  value,
  options: options.map(([v, l]) => ({ value: v, label: l })),
  readonly: false
})

describe('exposureSummary', () => {
  const base = [prop(PROP.iso, '100'), prop(PROP.aperture, '8'), prop(PROP.shutter, '1/125')]

  it('shows Kelvin only when white balance is set by color temperature', () => {
    const kelvin = [...base, prop(PROP.whiteBalance, 'Kelvin', [['Auto', 'Auto'], ['Kelvin', 'Kelvin']]), prop(PROP.colorTemp, '5200')]
    expect(exposureSummary(kelvin)).toEqual(['ISO 100', 'f/8', '1/125', '5200K'])
  })

  it('shows the white balance name otherwise, never "0K"', () => {
    const auto = [...base, prop(PROP.whiteBalance, 'Auto', [['Auto', 'Auto'], ['Kelvin', 'Kelvin']]), prop(PROP.colorTemp, '0')]
    expect(exposureSummary(auto)).toEqual(['ISO 100', 'f/8', '1/125', 'WB Auto'])
    const kelvinZero = [...base, prop(PROP.whiteBalance, 'Kelvin'), prop(PROP.colorTemp, '0')]
    expect(exposureSummary(kelvinZero)).toEqual(['ISO 100', 'f/8', '1/125', 'WB Kelvin'])
  })

  it('keeps the temperature when the camera has no white balance setting', () => {
    expect(exposureSummary([...base, prop(PROP.colorTemp, '4500')])).toEqual(['ISO 100', 'f/8', '1/125', '4500K'])
  })
})
