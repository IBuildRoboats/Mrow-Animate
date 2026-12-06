import { describe, expect, it } from 'vitest'
import { IdleShutoff, formatShutoff, type IdlePhase } from './idleShutoff'
import { sanitizePrefs } from '@/state/prefsStore'

/** Fake camera + clock around an IdleShutoff. Async stop/start resolve when `settle()` is awaited. */
function setup(opts: { timeout?: number; stopOk?: boolean; manualStop?: boolean } = {}) {
  const env = {
    t: 0,
    timeout: opts.timeout ?? 180,
    live: true,
    busy: false,
    stops: 0,
    starts: 0,
    phases: [] as [IdlePhase, number | null][],
    releaseStop: null as null | ((ok: boolean) => void)
  }
  const ctl = new IdleShutoff({
    now: () => env.t,
    timeoutSec: () => env.timeout,
    liveViewOn: () => env.live,
    busy: () => env.busy,
    stop: () => {
      env.stops++
      if (opts.manualStop) return new Promise<boolean>((r) => (env.releaseStop = r)).then((ok) => ((env.live = !ok), ok))
      const ok = opts.stopOk ?? true
      if (ok) env.live = false
      return Promise.resolve(ok)
    },
    start: () => {
      env.starts++
      env.live = true
      return Promise.resolve(true)
    },
    onChange: (p, s) => env.phases.push([p, s])
  })
  const advance = (sec: number): void => {
    env.t += sec * 1000
    ctl.tick()
  }
  return { env, ctl, advance }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('IdleShutoff', () => {
  it('stops live view after the timeout without activity, not before', async () => {
    const { env, ctl, advance } = setup({ timeout: 180 })
    advance(179)
    expect(env.stops).toBe(0)
    advance(1)
    expect(env.stops).toBe(1)
    await settle()
    expect(ctl.state).toBe('paused')
    expect(env.phases.at(-1)).toEqual(['paused', 180])
  })

  it('activity restarts the countdown', () => {
    const { env, ctl, advance } = setup({ timeout: 10 })
    advance(9)
    ctl.activity()
    advance(9)
    expect(env.stops).toBe(0)
    advance(1)
    expect(env.stops).toBe(1)
  })

  it('resumes on activity only after its own pause', async () => {
    const { env, ctl, advance } = setup({ timeout: 10 })
    advance(10)
    await settle()
    ctl.activity()
    expect(env.starts).toBe(1)
    await settle()
    expect(ctl.state).toBe('active')
    expect(env.live).toBe(true)
    expect(env.phases.at(-1)).toEqual(['active', null])
    // The countdown starts over after resuming.
    advance(9)
    expect(env.stops).toBe(1)
  })

  it('never restarts live view the user turned off or after a disconnect', async () => {
    const { env, ctl, advance } = setup({ timeout: 10 })
    env.live = false // user / disconnect stopped it
    advance(60)
    ctl.activity()
    expect(env.stops).toBe(0)
    expect(env.starts).toBe(0)

    env.live = true
    ctl.liveViewChanged(true)
    advance(10)
    await settle()
    expect(ctl.state).toBe('paused')
    ctl.reset() // camera disconnected while paused
    ctl.activity()
    expect(env.starts).toBe(0)
    expect(env.phases.at(-1)).toEqual(['active', null])
  })

  it('forgets the pause if someone else starts live view', async () => {
    const { env, ctl, advance } = setup({ timeout: 10 })
    advance(10)
    await settle()
    env.live = true
    ctl.liveViewChanged(true)
    expect(ctl.state).toBe('active')
    ctl.activity()
    expect(env.starts).toBe(0)
  })

  it('does nothing when disabled (0)', () => {
    const { env, advance } = setup({ timeout: 0 })
    advance(100000)
    expect(env.stops).toBe(0)
  })

  it('never stops during a capture / focus, and counts it as activity', () => {
    const { env, advance } = setup({ timeout: 10 })
    env.busy = true
    advance(60)
    expect(env.stops).toBe(0)
    env.busy = false
    advance(9)
    expect(env.stops).toBe(0)
    advance(1)
    expect(env.stops).toBe(1)
  })

  it('waits for a running capture to finish before resuming', async () => {
    const { env, ctl, advance } = setup({ timeout: 10 })
    advance(10)
    await settle()
    env.busy = true
    ctl.activity()
    expect(env.starts).toBe(0)
    advance(1)
    expect(env.starts).toBe(0)
    env.busy = false
    advance(1)
    expect(env.starts).toBe(1)
  })

  it('activity during the stop resumes right after it', async () => {
    const { env, ctl, advance } = setup({ timeout: 10, manualStop: true })
    advance(10)
    expect(ctl.state).toBe('stopping')
    ctl.activity()
    env.releaseStop!(true)
    await settle()
    expect(env.starts).toBe(1)
  })

  it('stays active when the stop fails', async () => {
    const { env, ctl, advance } = setup({ timeout: 10, stopOk: false })
    advance(10)
    await settle()
    expect(ctl.state).toBe('active')
    advance(9)
    expect(env.stops).toBe(1)
  })

  it('touch (playback) restarts the countdown without resuming', async () => {
    const { env, ctl, advance } = setup({ timeout: 10 })
    advance(9)
    ctl.touch()
    advance(9)
    expect(env.stops).toBe(0)
    advance(1)
    await settle()
    ctl.touch()
    expect(env.starts).toBe(0)
    expect(ctl.state).toBe('paused')
  })
})

describe('formatShutoff / prefs', () => {
  it('formats durations', () => {
    expect(formatShutoff(5)).toBe('5 s')
    expect(formatShutoff(180)).toBe('3 min')
    expect(formatShutoff(90)).toBe('1 min 30 s')
  })

  it('sanitizes stored prefs', () => {
    expect(sanitizePrefs(null).liveViewShutoffSec).toBe(180)
    expect(sanitizePrefs({ liveViewShutoffSec: 'x' }).liveViewShutoffSec).toBe(180)
    expect(sanitizePrefs({ liveViewShutoffSec: -5 }).liveViewShutoffSec).toBe(0)
    expect(sanitizePrefs({ liveViewShutoffSec: 99999 }).liveViewShutoffSec).toBe(3600)
    expect(sanitizePrefs({ liveViewShutoffSec: 45 }).liveViewShutoffSec).toBe(45)
  })
})
