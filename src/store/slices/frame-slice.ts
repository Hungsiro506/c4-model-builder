import type { StateCreator } from 'zustand'
import type { WorkspaceState } from '../workspace-types'
import type { Frame } from '@/types/model'
import { nanoid, pushUndoSnapshot } from '../internals'

export type FrameSlice = Pick<WorkspaceState, 'addFrame' | 'updateFrame' | 'deleteFrame'>

export const createFrameSlice: StateCreator<
  WorkspaceState,
  [['zustand/immer', never]],
  [],
  FrameSlice
> = (set) => ({
  addFrame: (frame) => {
    const id = nanoid(8)
    set((s) => {
      if (!s.workspace) return
      pushUndoSnapshot(s)
      if (!s.workspace.model.frames) s.workspace.model.frames = []
      s.workspace.model.frames.push({ ...frame, id })
    })
    return id
  },

  updateFrame: (id, patch) => set((s) => {
    if (!s.workspace) return
    const frame = s.workspace.model.frames?.find(f => f.id === id)
    if (!frame) return
    let changed = false
    if (patch.x !== undefined && frame.x !== patch.x) { frame.x = patch.x; changed = true }
    if (patch.y !== undefined && frame.y !== patch.y) { frame.y = patch.y; changed = true }
    if (patch.w !== undefined && frame.w !== patch.w) { frame.w = patch.w; changed = true }
    if (patch.h !== undefined && frame.h !== patch.h) { frame.h = patch.h; changed = true }
    if (patch.label !== undefined && frame.label !== patch.label) { frame.label = patch.label; changed = true }
    if (patch.elementIds !== undefined) { frame.elementIds = patch.elementIds; changed = true } // array, always treat as a change
    if (!changed) return
    pushUndoSnapshot(s)
  }),

  deleteFrame: (id) => set((s) => {
    if (!s.workspace) return
    if (!s.workspace.model.frames?.some(f => f.id === id)) return
    pushUndoSnapshot(s)
    s.workspace.model.frames = s.workspace.model.frames!.filter(f => f.id !== id)
  }),
})
