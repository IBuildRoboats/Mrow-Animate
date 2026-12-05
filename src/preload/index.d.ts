import type { MrowApi } from '../shared/ipc'

declare global {
  interface Window {
    mrow: MrowApi
  }
}

export {}
