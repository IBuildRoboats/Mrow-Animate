/** Timeline edit tool (Select / Slip / Razor), like Premiere's tool palette. Transient: not saved. */
import { create } from 'zustand'

export type TimelineTool = 'select' | 'slip' | 'razor'

interface ToolState {
  tool: TimelineTool
  setTool(tool: TimelineTool): void
}

export const useTimelineTool = create<ToolState>((set) => ({
  tool: 'select',
  setTool: (tool) => set({ tool })
}))

export const setTimelineTool = (tool: TimelineTool): void => useTimelineTool.getState().setTool(tool)
