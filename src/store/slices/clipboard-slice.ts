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
    set((s) => {
      if (!s.workspace || !s.activeViewKey) return
      createdIds = pasteElementsFromClipboard(s.workspace, ids, s.activeViewKey, () => nanoid(8))
      if (createdIds.length === 0) return
      pushUndoSnapshot(s)
      s.selectedElementIds = createdIds
      s.selectedRelationshipId = null
      s.selectedGroupId = null
    })
    if (createdIds.length > 0) {
      announce(createdIds.length === 1 ? '1 pasted' : `${createdIds.length} pasted`)
      get().revalidateScope()
    }
    return createdIds
  },
})
