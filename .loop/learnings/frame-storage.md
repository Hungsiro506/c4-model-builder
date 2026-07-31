# Frame storage (S1)

Frame type lives in `Model` (`src/types/model.ts`) as `frames?: Frame[]` —
**inside** `workspace.model`, not a sidecar-only sibling field on
`WorkspaceState` like `tableData`/`fkEdges`. This was a deliberate choice:
S1's acceptance requires frame CRUD to be undo-tracked "mirroring
group-slice", and `undo()`/`redo()` only snapshot `s.workspace` (see
`src/store/internals.ts` `pushUndoSnapshot`/`undoSnapshot`). Fields outside
`workspace` (tableData, fkEdges) are NOT undo-tracked. Putting frames inside
`workspace.model` gets undo/redo for free, same as `model.groups`.

DSL purity is safe by construction: `src/lib/dsl/serializer.ts` reads
`model.people`/`model.softwareSystems`/`model.relationships`/`model.groups`
by explicit name — it never iterates `Object.keys(model)` — so an added
`model.frames` field is automatically invisible to DSL output. Don't
introduce a generic "serialize all model fields" loop in the serializer or
this invariant breaks silently.

`frames` is optional (`frames?: Frame[]`), not required, because dozens of
test fixtures construct `Model` object literals directly with
`groups: []` and no `frames` key — making it required would force edits
across 30+ test files for zero benefit.

Sidecar codec (`src/lib/sidecar.ts`): `extractSidecar`/`applySidecar` read
and write `workspace.model.frames` directly (no extra function param),
unlike `tableData`/`fkEdges` which are threaded through as separate
arguments because they live outside the `Workspace` object.

Store slice: `src/store/slices/frame-slice.ts`, mirrors
`src/store/slices/group-slice.ts` 1:1 (`addFrame`/`updateFrame`/
`deleteFrame`, `pushUndoSnapshot` on each mutation). `addFrame(frame:
Omit<Frame, 'id'>): string` returns the new frame's id.

Element deletion cascade: `cascadeDeleteElements` in
`src/store/workspace-helpers.ts` prunes `frame.elementIds` the same way it
prunes `group.elementIds` — guarded with `if (ws.model.frames)` since the
field is optional.

For S2 (draw-mode + drag-capture) and S3 (rename/resize/delete UI): the
store API is already there. `Frame = { id, x, y, w, h, label, elementIds }`.
No per-view scoping — frames are global like groups, matching the literal
acceptance-criteria shape in S1 (no `viewKey` field).
