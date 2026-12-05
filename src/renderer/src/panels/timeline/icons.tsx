/** Small inline SVG icons used by the timeline, transport bar and library (currentColor). */
import type { ReactNode, SVGProps } from 'react'

type P = SVGProps<SVGSVGElement> & { size?: number }

function Svg({ size = 14, children, ...rest }: P & { children: ReactNode }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} {...rest}>
      {children}
    </svg>
  )
}

export const IconEye = (p: P): ReactNode => (
  <Svg {...p}>
    <path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z" />
    <circle cx="8" cy="8" r="2" />
  </Svg>
)
export const IconEyeOff = (p: P): ReactNode => (
  <Svg {...p}>
    <path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z" opacity={0.5} />
    <path d="M2.5 13.5l11-11" />
  </Svg>
)
export const IconLock = (p: P): ReactNode => (
  <Svg {...p}>
    <rect x="3" y="7" width="10" height="7" rx="1.2" />
    <path d="M5.5 7V5a2.5 2.5 0 015 0v2" />
  </Svg>
)
export const IconUnlock = (p: P): ReactNode => (
  <Svg {...p}>
    <rect x="3" y="7" width="10" height="7" rx="1.2" />
    <path d="M5.5 7V5a2.5 2.5 0 014.8-1" />
  </Svg>
)
export const IconPointer = (p: P): ReactNode => (
  <Svg {...p}>
    <path d="M3 2l9 6-4 .8L6 13z" strokeLinejoin="round" />
  </Svg>
)
export const IconRazor = (p: P): ReactNode => (
  <Svg {...p}>
    <circle cx="4" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <path d="M5.4 10.6L12 2M10.6 10.6L4 2" />
  </Svg>
)
export const IconSlip = (p: P): ReactNode => (
  <Svg {...p}>
    <path d="M1.5 8h13M4 5L1.5 8 4 11M12 5l2.5 3L12 11" />
  </Svg>
)
export const IconGrid = (p: P): ReactNode => (
  <Svg {...p}>
    <rect x="2" y="2" width="5" height="5" />
    <rect x="9" y="2" width="5" height="5" />
    <rect x="2" y="9" width="5" height="5" />
    <rect x="9" y="9" width="5" height="5" />
  </Svg>
)
export const IconList = (p: P): ReactNode => (
  <Svg {...p}>
    <path d="M2 4h12M2 8h12M2 12h12" />
  </Svg>
)
export const IconPlay = (p: P): ReactNode => (
  <Svg {...p} fill="currentColor" stroke="none">
    <path d="M4 2.5v11l9.5-5.5z" />
  </Svg>
)
export const IconPause = (p: P): ReactNode => (
  <Svg {...p} fill="currentColor" stroke="none">
    <rect x="3.5" y="2.5" width="3" height="11" rx="0.5" />
    <rect x="9.5" y="2.5" width="3" height="11" rx="0.5" />
  </Svg>
)
export const IconStepBack = (p: P): ReactNode => (
  <Svg {...p} fill="currentColor" stroke="none">
    <path d="M8 3v10L2 8zM14 3v10L8 8z" />
  </Svg>
)
export const IconStepFwd = (p: P): ReactNode => (
  <Svg {...p} fill="currentColor" stroke="none">
    <path d="M2 3v10l6-5zM8 3v10l6-5z" />
  </Svg>
)
export const IconToStart = (p: P): ReactNode => (
  <Svg {...p} fill="currentColor" stroke="none">
    <rect x="2" y="3" width="1.8" height="10" />
    <path d="M14 3v10L4.5 8z" />
  </Svg>
)
export const IconToEnd = (p: P): ReactNode => (
  <Svg {...p} fill="currentColor" stroke="none">
    <rect x="12.2" y="3" width="1.8" height="10" />
    <path d="M2 3v10l9.5-5z" />
  </Svg>
)
export const IconLoop = (p: P): ReactNode => (
  <Svg {...p}>
    <path d="M3 9V7a3 3 0 013-3h7M11 2l2 2-2 2M13 7v2a3 3 0 01-3 3H3M5 14l-2-2 2-2" />
  </Svg>
)
