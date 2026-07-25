import type { StateCreator } from 'zustand'
import type { WorkspaceState } from '../workspace-types'
import { announce } from '@/lib/announce'
import { nanoid, pushUndoSnapshot } from '../internals'
import { pasteElementsFromClipboard } from '../workspace-helpers'

/** In-app clipboard buffer: Cmd/Ctrl+C stores selected element ids (single-tab,
 *  not the OS clipboard); Cmd/Ctrl+V deep-copies them as brand-new elements into
 *  whatever view is active, which may differ from the view they were copied
 *  from. The buffer persists across pastes so copy-once/paste-many works. */
export type ClipboardSlice = Pick<WorkspaceState,
  | 'clipboardElementIds' | 'copySelection' | 'pasteClipboard'
>

export const createClipboardSlice: StateCreator<
  WorkspaceState,
  [['zustand/immer', never]],
  [],
  ClipboardSlice
> = (set, get) => ({
  clipboardElementIds: [],

  copySelection: () => {
    const ids = get().selectedElementIds
    if (ids.length === 0) return
    set((s) => {
      s.clipboardElementIds = [...ids]
    })
    announce(ids.length === 1 ? '1 copied' : `${ids.length} copied`)
  },

  pasteClipboard: () => {
    const ids = get().clipboardElementIds
    if (ids.length === 0) return []
    let createdIds: string[] = []
    let skippedCount = 0
    set((s) => {
      if (!s.workspace || !s.activeViewKey) return
      const result = pasteElementsFromClipboard(s.workspace, ids, s.activeViewKey, () => nanoid(8))
      createdIds = result.createdIds
      skippedCount = result.skippedCount
      if (createdIds.length === 0) return
      pushUndoSnapshot(s)
      s.selectedElementIds = createdIds
      s.selectedRelationshipId = null
      s.selectedGroupId = null
    })
    if (skippedCount > 0) {
      announce(`${createdIds.length} pasted, ${skippedCount} skipped`)
    } else if (createdIds.length > 0) {
      announce(createdIds.length === 1 ? '1 pasted' : `${createdIds.length} pasted`)
    }
    if (createdIds.length > 0) {
      get().revalidateScope()
    }
    return createdIds
  },
})
