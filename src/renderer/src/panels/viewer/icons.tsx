/** Tiny stroke icons for the viewer toolbar / HUD (currentColor). */
import type { ReactNode } from 'react'

type P = { className?: string }
const base = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

export const IconEye = ({ className = 'vt-icon' }: P): ReactNode => (
  <svg viewBox="0 0 16 16" className={className} {...base}>
    <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" />
    <circle cx="8" cy="8" r="2" />
  </svg>
)

export const IconThirds = ({ className = 'vt-icon' }: P): ReactNode => (
  <svg viewBox="0 0 16 16" className={className} {...base}>
    <rect x="1.5" y="2.5" width="13" height="11" rx="1" />
    <path d="M5.8 2.5v11M10.2 2.5v11M1.5 6.2h13M1.5 9.8h13" />
  </svg>
)

export const IconGrid = ({ className = 'vt-icon' }: P): ReactNode => (
  <svg viewBox="0 0 16 16" className={className} {...base}>
    <rect x="1.5" y="2.5" width="13" height="11" rx="1" />
    <path d="M4.75 2.5v11M8 2.5v11M11.25 2.5v11M1.5 5.25h13M1.5 8h13M1.5 10.75h13" strokeWidth={0.9} />
  </svg>
)

export const IconSafe = ({ className = 'vt-icon' }: P): ReactNode => (
  <svg viewBox="0 0 16 16" className={className} {...base}>
    <rect x="1.5" y="2.5" width="13" height="11" rx="1" strokeDasharray="2 1.6" />
    <rect x="4" y="5" width="8" height="6" rx="0.5" />
  </svg>
)

export const IconSplit = ({ className = 'vt-icon' }: P): ReactNode => (
  <svg viewBox="0 0 16 16" className={className} {...base}>
    <rect x="1.5" y="2.5" width="13" height="11" rx="1" />
    <path d="M10 2.5 6 13.5" />
  </svg>
)

export const IconPeaking = ({ className = 'vt-icon' }: P): ReactNode => (
  <svg viewBox="0 0 16 16" className={className} {...base}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 1v2.5M8 12.5V15M1 8h2.5M12.5 8H15" />
    <circle cx="8" cy="8" r="1.2" fill="currentColor" />
  </svg>
)

export const IconHistogram = ({ className = 'vt-icon' }: P): ReactNode => (
  <svg viewBox="0 0 16 16" className={className} {...base}>
    <path d="M1.5 13.5h13" />
    <path d="M2.5 13.5 4.5 9l2 1.5 2-6 2 4 2-2 1.5 7" />
  </svg>
)

export const IconCamera = ({ className = 'lv-empty-icon' }: P): ReactNode => (
  <svg viewBox="0 0 24 24" className={className} {...base} strokeWidth={1.2}>
    <path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.6l1.4-2h7l1.4 2h2.6A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    <circle cx="12" cy="13" r="3.6" />
  </svg>
)

export const IconFrame = ({ className = 'lv-empty-icon' }: P): ReactNode => (
  <svg viewBox="0 0 24 24" className={className} {...base} strokeWidth={1.2}>
    <rect x="3" y="5" width="18" height="14" rx="1.5" />
    <path d="M3 15l5-4 4 3 3-2 6 4" />
    <circle cx="15.5" cy="9" r="1.4" />
  </svg>
)

/** Deflicker: half-lit disc (exposure). */
export const IconDeflicker = ({ className = 'vt-icon' }: P): ReactNode => (
  <svg viewBox="0 0 16 16" className={className} {...base}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" stroke="none" />
  </svg>
)
