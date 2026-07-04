# PRD — Free-form Frame (draw a wrapper, auto-capture nodes)

> Status: **frozen** 2026-07-04. Approved verbally by PM.
> Source: `docs/SCALING-DESIGN.md` §10 "Free-form rectangle".
> On any disagreement, this file wins over `prd.json`.

## What we agreed

A new canvas tool: the user picks a "draw frame" toolbar button, click-drags an
Excalidraw-style rectangle on the canvas, and on release the frame is created with a
one-time **snapshot** of every node whose **center point** falls inside it. The frame is a
**labeled visual backdrop** — it stays drawn where the user put it, has its own persisted
geometry, and can be resized, relabeled, and deleted.

## Key decision — NOT the existing Group primitive

The code map showed the existing `Group` (`src/types/model.ts:77`, DSL-serialized via
`group "name" { members }` in `serializer.ts`/`parser-model.ts`) is the wrong base:

| Aspect            | Existing Group                        | Free-form Frame (this feature) |
|-------------------|---------------------------------------|--------------------------------|
| Storage           | **DSL** `group` block                 | **Sidecar only**               |
| Geometry          | none — box derived from members       | own persisted `x,y,w,h`        |
| Min members       | ≥2 (else box not rendered)            | ≥1 (0 → discarded at draw)     |
| Drag behavior     | drags all members together            | purely visual, moves alone     |
| Label             | name (via DSL)                        | editable inline, sidecar       |

Therefore the frame is a **new sidecar data model**, not a reuse of Group. This also
**guarantees the DSL-purity invariant**: frames never touch the DSL parser/serializer, so
the `.dsl` is byte-unchanged. (The scaling-doc's "reuse Group/Boundary primitives" note is
superseded for these semantics — recorded here on purpose.)

## Scope (v1)

- Draw frame via toolbar tool (click-drag, Excalidraw-style).
- Auto-capture members by **center-point** at draw time (one-time snapshot).
- Discard a frame that captures zero nodes.
- Editable inline label.
- Resizable and deletable after creation.
- Frame persists in sidecar and round-trips across reload.

## Non-goals (v1) — explicitly out

- **No live re-capture.** Membership is a draw-time snapshot only. Dragging a node into/out
  of a frame later does NOT change membership. Moving/resizing the frame does NOT re-capture.
- **No move-together / no reparenting.** Frame is purely visual; captured nodes are not
  children and do not move with the frame.
- **Membership is inert metadata (option a).** Captured `elementIds` are stored and
  observable in the sidecar, but drive no runtime visual/behavioral effect in v1.
- **No DSL serialization.** Frames live in sidecar only; `.dsl` untouched.

## Decisions locked

- **Draw gesture:** click-drag sizes the rect (Excalidraw-style), release finalizes.
- **Capture rule:** node counts as inside when its **center point** is inside the rect.
- **Empty draw:** rect capturing 0 node-centers is **discarded** (nothing persists).
- **Membership model:** inert snapshot (option a).
- **Trigger:** toolbar button in `FloatingToolRail`, toggles a draw mode (mirrors
  `multiSelectMode`).
- **Label:** editable inline (double-click).
- **Overlap (PM deferred → my call):** a node inside two overlapping frames belongs to
  **both** — each frame captures independently by center-point.
- **Z-order (PM deferred → my call):** frame renders on its **own layer, behind nodes,
  above the pane**; body pointer-transparent so it doesn't steal node interaction.

## Relevant code seams (from code map)

- Sidecar schema: `src/lib/sidecar.ts:76` (`SidecarData`) — add a `frames` field; extract
  at `sidecar.ts:174`, apply at `sidecar.ts:264`. Precedent for persisted geometry:
  `ElementInView` x/y (`model.ts:104`).
- Store slice precedent: `src/store/slices/group-slice.ts` (`addGroup/updateGroup/
  deleteGroup`, `nanoid(8)`, undo snapshot).
- Deleted-element membership cleanup precedent: `src/store/workspace-helpers.ts:514`.
- Toolbar: `src/components/layout/FloatingToolRail.tsx:38` (`RailBtn` primitive); mode-flag
  precedent `multiSelectMode`.
- Canvas pane/gesture: `src/components/canvas/Canvas.tsx` — `<ReactFlow>` at `:1373`,
  `panOnDrag` at `:1403`, drag refs at `:931/968`. No draw gesture exists yet; add a pane
  pointer-mode.
- Node type registration: `src/components/canvas/nodes/index.ts:14`. Render precedents:
  `GroupNode.tsx` (dashed backdrop, `zIndex:-1`, `pointerEvents:none` body),
  `BoundaryNode.tsx`.
- Node builder: `src/components/canvas/canvasBuilders.ts` (`buildGroupNodes:264`,
  `buildBoundaryNodes:368`).
- fileIO load validation: `src/lib/fileIO.ts:397`.
- E2E harness: `e2e/fixtures/workspace.ts` (`addGroup:154`, `window.__testAddGroup`); group
  specs under `e2e/canvas/group-*.spec.ts`. Add `window.__testAddFrame` hook + frame specs.

## Stories

### S1 — Frame data model & persistence (headless)
- New sidecar section `frames: [{ id, x, y, w, h, label, elementIds }]` added to
  `SidecarData`; extracted and applied in the sidecar codec.
- Store slice actions `addFrame`, `updateFrame(id, patch)`, `deleteFrame(id)`, undo-tracked,
  mirroring `group-slice`.
- Round-trip: create a frame → serialize sidecar → reload → frame identical (geometry,
  label, members).
- `.dsl` serializer output is **byte-identical** with vs without frames present.
- When an element is deleted, its id is pruned from every frame's `elementIds`.
- `window.__testAddFrame(frame)` test hook exposed for E2E.

### S2 — Draw tool, auto-capture, render
- A new toolbar button appears in `FloatingToolRail`; clicking it enters "draw frame" mode
  (a visible active/pressed state, mirroring the multi-select toggle).
- In draw mode, pressing and dragging on the canvas pane draws a rectangle that tracks the
  cursor; releasing finalizes it.
- On finalize, every node whose center point is inside the drawn rect is snapshotted into
  the frame's `elementIds`.
- A finalized rect containing zero node-centers is discarded — no frame is created/persisted.
- A finalized rect containing ≥1 node-center creates a persisted frame that stays drawn.
- The frame renders as a rectangle behind nodes (own layer, above pane), with a
  pointer-transparent body.
- After finalize, the tool returns to normal select mode.

### S3 — Label, resize, delete
- The frame shows a title that is editable inline (double-click to edit); the edited label
  persists across reload.
- The frame is resizable after creation; the new geometry persists.
- Deleting the frame removes only the frame — captured nodes remain on the canvas unchanged.
- Moving the frame changes only the frame position; captured nodes do not move and are not
  reparented (purely-visual invariant).

## Open items (post-v1, not in scope)
- Whether membership should later drive export / styling / "select members" (deferred; v1
  keeps it inert).
- Snap-to-grid / minimum frame size polish.
- Live re-capture as an opt-in mode.

## Progress log
- 2026-07-04: PRD interviewed, code-mapped, and frozen. PM approved; overlap + z-order
  delegated to author (recorded above).
