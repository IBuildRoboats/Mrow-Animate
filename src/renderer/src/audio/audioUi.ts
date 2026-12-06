/** Transient UI state for audio (not saved). */
import { create } from 'zustand'
import type { Id } from '@shared/project'

interface AudioUiState {
  /** Selected audio assets in Library > Audio. */
  selection: Id[]
  /** An import is running (button shows "Importing…"). */
  importing: boolean
  set(patch: Partial<Omit<AudioUiState, 'set'>>): void
}

export const useAudioUi = create<AudioUiState>((set) => ({
  selection: [],
  importing: false,
  set: (patch) => set(patch)
}))

/** Runs an import with the busy flag set. */
export async function withImporting<T>(fn: () => Promise<T>): Promise<T> {
  useAudioUi.getState().set({ importing: true })
  try {
    return await fn()
  } finally {
    useAudioUi.getState().set({ importing: false })
  }
}
