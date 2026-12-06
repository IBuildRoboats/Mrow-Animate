/**
 * Live view inactivity shutoff (pure logic, no DOM / stores; wired up in liveViewIdle.ts).
 *
 * Phases: active -> (no activity for timeoutSec while live view runs) -> stopping -> paused
 *         paused -> (activity) -> resuming -> active
 * Only a pause made here is ever resumed: if live view or the camera changes for another reason
 * (user stopped it, disconnect, reconnect), the pause is forgotten.
 */
export type IdlePhase = 'active' | 'stopping' | 'paused' | 'resuming'

export interface IdleShutoffDeps {
  now(): number
  /** Current setting; <= 0 disables the shutoff. */
  timeoutSec(): number
  liveViewOn(): boolean
  /** A capture / focus / connect is running: never stop or restart live view under it. */
  busy(): boolean
  /** Stops live view; resolves true if it was stopped. */
  stop(): Promise<boolean>
  /** Restarts live view; resolves true if it is running again. */
  start(): Promise<boolean>
  /** Phase changes. `pausedAfterSec` = the timeout that caused the pause (null unless paused / resuming). */
  onChange(phase: IdlePhase, pausedAfterSec: number | null): void
}

export class IdleShutoff {
  private phase: IdlePhase = 'active'
  private last: number
  private wantResume = false
  /** Bumped whenever an async stop/start result must be ignored. */
  private epoch = 0
  private pausedAfter: number | null = null

  constructor(private readonly d: IdleShutoffDeps) {
    this.last = d.now()
  }

  get state(): IdlePhase {
    return this.phase
  }

  /** User activity: restarts the countdown and resumes live view if the shutoff paused it. */
  activity(): void {
    this.last = this.d.now()
    if (this.phase === 'paused' || this.phase === 'stopping') {
      this.wantResume = true
      this.maybeResume()
    }
  }

  /** Ongoing activity (e.g. playback): restarts the countdown without resuming anything. */
  touch(): void {
    this.last = this.d.now()
  }

  /** Live view was switched on or off (by anyone, including us). */
  liveViewChanged(on: boolean): void {
    if (on && this.phase === 'paused') this.reset() // someone else started it
    else if (on && this.phase === 'active') this.touch()
  }

  /** Camera connected / disconnected / switched: forget any pause. */
  reset(): void {
    this.epoch++
    this.wantResume = false
    this.last = this.d.now()
    this.setPhase('active', null)
  }

  /** Call periodically (about once a second). */
  tick(): void {
    const now = this.d.now()
    if (this.phase === 'paused') {
      this.maybeResume()
      return
    }
    if (this.phase !== 'active') return
    if (this.d.busy()) {
      this.last = now
      return
    }
    const t = this.d.timeoutSec()
    if (!(t > 0) || !this.d.liveViewOn() || now - this.last < t * 1000) return
    const ep = ++this.epoch
    this.wantResume = false
    this.setPhase('stopping', t)
    const done = (ok: boolean): void => {
      if (ep !== this.epoch) return
      if (!ok) {
        this.last = this.d.now()
        this.setPhase('active', null)
        return
      }
      this.setPhase('paused', t)
      this.maybeResume()
    }
    this.d.stop().then(done, () => done(false))
  }

  private maybeResume(): void {
    if (this.phase !== 'paused' || !this.wantResume || this.d.busy()) return
    const ep = ++this.epoch
    this.wantResume = false
    this.setPhase('resuming', this.pausedAfter)
    const done = (): void => {
      if (ep !== this.epoch) return
      this.last = this.d.now()
      this.setPhase('active', null)
    }
    this.d.start().then(done, done)
  }

  private setPhase(phase: IdlePhase, pausedAfter: number | null): void {
    if (phase === this.phase && pausedAfter === this.pausedAfter) return
    this.phase = phase
    this.pausedAfter = pausedAfter
    this.d.onChange(phase, pausedAfter)
  }
}

/** "45 s", "3 min", "1 min 30 s". */
export function formatShutoff(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  const r = s % 60
  return r ? `${m} min ${r} s` : `${m} min`
}
