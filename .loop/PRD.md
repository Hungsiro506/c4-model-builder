# PRD — Copy & Paste elements (clipboard buffer)

Status: **read-back / awaiting approval**
Date: 2026-07-06

## Problem

Building a new system/container from scratch is tedious. Users want
Excalidraw-style `Cmd/Ctrl+C` → `Cmd/Ctrl+V` to spawn new elements fast,
including pasting into a **different view** than the one they copied from.

## What already exists (do NOT rebuild)

- `Cmd/Ctrl+D` → `duplicateElements(selectedElementIds)` — clones the
  selected subtree in-place in the **active** view: fresh `nanoid(8)` ids,
  `"<name> copy"` names (deduped via `uniqueElementName`), deep-copies
  children (system→containers→components), **re-creates relationships
  between copied elements**, mirrors sibling-view auto-add, offsets
  position `+60/+30`, selects the new elements, one undo snapshot.
  - Store action: `element-slice.ts:192` `duplicateElements(ids) → string[]`
  - Core helper: `workspace-helpers.ts:290` `duplicateElementsInTree(ws, ids, activeViewKey, nanoid)`
  - Keyboard: `useKeyboardShortcuts.ts:71` `mod+d`
- `getCreatableTypes(ws, viewKey)` already reports what a view can hold:
  `canCreatePerson`, `canCreateSystem`, `canCreateContainer` (= focal
  systemId or null), `canCreateComponent` (= focal containerId or null).
- `mod+c` / `mod+v` are **free** — no existing bindings.
- Only text/PNG clipboard exists today (`copySelectedAsPng`, DSL copy) —
  NOT element copy/paste. No `navigator.clipboard` for elements.

## The gap this feature fills

A **deferred, cross-view** clipboard: copy a selection now, paste it (as
brand-new deep-copied elements) into whatever view is active later —
skipping any element the target view's C4 scope can't legally hold.

## Decisions (agreed in interview)

1. **In-app buffer**, not the OS clipboard. Buffer is store state holding
   the copied element **ids**. Single-tab only.
2. **Paste creates NEW elements** (duplicate semantics), not
   add-existing-element-to-view. This is the "spawn a new system fast" win.
3. **Paste targets the ACTIVE view** (may differ from where copied).
4. **Deep copy**: a copied container brings its components; a copied
   system brings its containers + components. (Reuse existing engine.)
5. **No re-parenting** (cross-container / cross-system) — deferred. A
   container/component can only paste into a view scoped to its OWN parent.
6. **Skip scope-invalid elements silently**, then announce the count.
7. **Fixed-offset placement** (same as `Cmd+D`, `+60/+30`). No cursor
   tracking. Pasted elements missing a source position in the target view
   are **staggered** so they don't stack on one point.
8. Keep `Cmd/Ctrl+D` as-is. Copy/paste is additive.

## Non-goals

- Cross-container / cross-system re-parenting on paste (future).
- OS/system clipboard → cross-tab / cross-workspace paste (future).
- Paste at mouse-cursor position (future).
- Copying/pasting relationships selected on their own (only intra-set
  relationships between copied elements are carried, as today).

## Stories

### S1 — Copy selection to buffer, paste as new elements

As a user, I press `Cmd/Ctrl+C` to copy selected elements into a clipboard
buffer, and `Cmd/Ctrl+V` to paste them as new deep-copied elements into the
current view — including a view different from where I copied.

Acceptance:
- With ≥1 element selected, `Cmd/Ctrl+C` stores those element ids in the
  clipboard buffer (store state); it is non-destructive (selection/model
  unchanged) and announces `"N copied"`.
- `Cmd/Ctrl+C` with an empty selection → no-op; buffer unchanged.
- `Cmd/Ctrl+V` with a non-empty buffer creates new elements in the active
  view: each has a fresh id, `"<name> copy"` name (deduped), and deep-copies
  its children (copied system → its containers+components; copied container
  → its components).
- If two copied elements had a relationship between them, paste re-creates
  that relationship between the two new copies.
- After paste, the newly-created elements become the selection.
- A single paste is one undo step: one `Cmd/Ctrl+Z` removes all pasted
  elements at once.
- `Cmd/Ctrl+V` with an empty buffer → no-op.
- Buffer persists across pastes: copy once, paste twice → two independent
  sets of new elements.
- Multiple pasted elements that have no source position in the target view
  are staggered (distinct x/y), not stacked on one point.
- If a copied element was deleted before paste, it is silently skipped and
  paste continues with the rest.
- Command palette exposes "Copy selection" and "Paste" entries.

### S2 — Scope-aware paste (skip what the target view can't hold)

As a user, when I paste into a view whose C4 scope can't legally contain a
copied element, that element is skipped and I'm told how many were skipped.

Acceptance:
- A copied Person or Software System pastes only where
  `getCreatableTypes` allows it (system landscape / context views); in a
  Container or Component view it is skipped.
- A copied Container pastes only into a container view scoped to that
  container's OWN parent system (`canCreateContainer === parentSystemId`);
  anywhere else it is skipped (no re-parenting).
- A copied Component pastes only into a component view scoped to that
  component's OWN parent container (`canCreateComponent === parentContainerId`);
  anywhere else it is skipped.
- When some copied elements are skipped, paste still creates the valid ones
  and the announcement names the skip count (e.g. `"2 pasted, 1 skipped"`).
- When ALL copied elements are invalid for the active view, paste creates
  nothing, announces that nothing was pasted, and leaves the buffer intact.
- Skipping invalid elements does not break relationship cloning among the
  elements that WERE pasted.

## Tests

- Unit/integration (Vitest, `src/store/workspace.test.ts` style): copy sets
  buffer; paste creates new elements + relationships; undo; empty
  selection/buffer no-ops; stagger; deleted-source skip; scope filter per
  view type; all-invalid case; skip count.
- Reuse `__testParseAndLoad` / `__testGetWorkspace` harness patterns.
- E2E (Playwright) optional for the keyboard round-trip if unit coverage
  can't reach the keydown path.

## Open items

- (none — pending PM approval)
