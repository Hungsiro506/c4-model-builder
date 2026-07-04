import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow,
  Background,
  MiniMap,
  useNodesState,
  useEdgesState,
  useReactFlow,
  type Node,
  type Edge,
  type OnSelectionChangeParams,
  type Connection,
  BackgroundVariant,
  reconnectEdge,
} from '@xyflow/react'
import { applyAutoLayout } from '@/lib/canvasLayout'
import { fitNodesToViewport, isContentFitNode } from '@/lib/fitViewport'
import { saveViewport, loadViewport } from '@/lib/viewportStorage'
import type { HighlightFilters } from '@/lib/highlight'
import type { View, Workspace, TableDef } from '@/types/model'
import { useWorkspaceStore, getActiveView, allViewsOf, buildRelationshipMap } from '@/store/workspace'
import { useSettingsStore } from '@/store/settings'
import {
  THEMES,
  THEME_CANVAS_BACKGROUNDS,
  THEME_SELECTION_COLORS,
  THEME_EDGE_COLORS,
  THEME_LABEL_COLORS,
  THEME_LABEL_MUTED_COLORS,
  isLightCanvasTheme,
} from '@/lib/themes'
import { nodeTypes } from './nodes'
import type { EdgeTypes } from '@xyflow/react'
import RelationshipEdge from './edges/RelationshipEdge'
import {
  buildNodes,
  buildEdges,
  buildCompositeEdges,
  buildTableEdges,
  fkReconnectDecision,
  buildGroupNodes,
  buildFrameNodes,
  buildBoundaryNodes,
  buildDrillableSet,
  buildBoundaryLayoutClusters,
  buildElementStyleIndex,
  buildExpandBoundaryNodes,
  computeExpandBoundaryRects,
  buildParentMap,
  isDatabaseContainer,
  tableNodeId,
  EXPAND_BOUNDARY_PREFIX,
} from './canvasBuilders'
import { highlightActive } from '@/lib/highlight'
import { canConnectElements } from '@/lib/connectionValidation'
import { expandComposite } from '@/lib/expandComposite'
import { axisForDirection, gapShiftMany, gapShiftCross, gapShiftCrossRect, EXPAND_MARGIN } from '@/lib/expandLayout'
import CanvasGuide from './CanvasGuide'

const edgeTypes: EdgeTypes = {
  relationship: RelationshipEdge,
}

const KBD_STYLE: React.CSSProperties = {
  padding: '2px 7px', borderRadius: 6,
  background: 'var(--glass-overlay-sm)', border: '1px solid var(--glass-overlay-md)',
  fontSize: 12, fontFamily: 'monospace', fontWeight: 700, lineHeight: '18px',
}

// Stable ReactFlow prop objects — defined outside the component to avoid re-creating
// them on every render (ReactFlow uses shallow equality to decide when to re-render).
const RF_PRO_OPTIONS = { hideAttribution: true }
const RF_SNAP_GRID: [number, number] = [32, 32]
const RF_DEFAULT_EDGE_OPTIONS = { type: 'relationship', reconnectable: true }
const RF_PAN_ON_DRAG_DEFAULT = [0]
const RF_PAN_ON_DRAG_SPACE = [0, 1, 2]
const SCOPE_BOUNDARY_PREFIX = '__scope_boundary__'

function isScopeBoundaryNode(node: Pick<Node, 'id'>): boolean {
  return node.id.startsWith(SCOPE_BOUNDARY_PREFIX)
}

function getViewportFitNodes(nodes: Node[]): Node[] {
  const contentNodes = nodes.filter(isContentFitNode)
  return contentNodes.length > 0 ? contentNodes : nodes.filter(isScopeBoundaryNode)
}

function getBoundaryMemberIds(workspace: Workspace | null | undefined, view: View | undefined, boundaryNodeId: string): Set<string> {
  const parentId = boundaryNodeId.startsWith(SCOPE_BOUNDARY_PREFIX)
    ? boundaryNodeId.slice(SCOPE_BOUNDARY_PREFIX.length)
    : null
  const memberIds = new Set<string>()
  if (!workspace || !view || !parentId) return memberIds

  if (view.type === 'container') {
    const system = workspace.model.softwareSystems.find((item) => item.id === parentId)
    for (const container of system?.containers ?? []) memberIds.add(container.id)
  } else if (view.type === 'component') {
    const container = workspace.model.softwareSystems
      .flatMap((system) => system.containers)
      .find((item) => item.id === parentId)
    for (const component of container?.components ?? []) memberIds.add(component.id)
  }

  return memberIds
}

/** Visible descendant element ids of an expand-in-place parent (system →
 *  containers + their components; container → its components). Used to drag an
 *  expanded box as a unit. */
function getExpandBoundaryMemberIds(
  workspace: Workspace | null | undefined,
  elementId: string,
  tableData?: Record<string, TableDef[]>,
): Set<string> {
  const ids = new Set<string>()
  if (!workspace) return ids
  for (const sys of workspace.model.softwareSystems) {
    if (sys.id === elementId) {
      for (const c of sys.containers) {
        ids.add(c.id)
        for (const comp of c.components) ids.add(comp.id)
        // Table children for Database containers inside the system
        if (tableData && isDatabaseContainer(c)) {
          const tables = tableData[c.id] ?? []
          for (const t of tables) ids.add(tableNodeId(c.id, t.id))
        }
      }
      return ids
    }
    for (const c of sys.containers) {
      if (c.id === elementId) {
        for (const comp of c.components) ids.add(comp.id)
        // Table children for Database containers
        if (tableData && isDatabaseContainer(c)) {
          const tables = tableData[elementId] ?? []
          for (const t of tables) ids.add(tableNodeId(elementId, t.id))
        }
        return ids
      }
    }
  }
  return ids
}

function getNestedGroupNodeIds(workspace: Workspace | null | undefined, memberIds: Set<string>, draggedNodeId: string): Set<string> {
  const nestedGroupIds = new Set<string>()
  if (!workspace || memberIds.size === 0) return nestedGroupIds

  for (const group of workspace.model.groups) {
    const groupNodeId = `group-${group.id}`
    if (groupNodeId === draggedNodeId || group.elementIds.length === 0) continue
    if (group.elementIds.every((id) => memberIds.has(id))) nestedGroupIds.add(groupNodeId)
  }

  return nestedGroupIds
}

function isOverlayNode(node: Pick<Node, 'id' | 'type'>): boolean {
  return node.type === 'group' || node.type === 'boundary' || node.type === 'frame' || node.id.startsWith('group-') || isScopeBoundaryNode(node)
}

/** A content node revealed by expand-in-place: it carries a model element but is
 *  NOT one of the view's own elements (those are the top-level/collapsed nodes).
 *  Only meaningful while something is expanded. */
function isExpandedChildNode(
  node: Node,
  view: View | null | undefined,
  expandedIds: Set<string>,
): boolean {
  if (expandedIds.size === 0 || isOverlayNode(node)) return false
  // Table nodes are synthetic children of expanded Database containers
  if (node.type === 'table') return true
  if (!node.data || !('element' in node.data)) return false
  return !(view?.elements.some((e) => e.id === node.id) ?? false)
}

function nodeNumberStyle(node: Node, key: 'width' | 'height'): number | undefined {
  const value = node.style?.[key]
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function sameOverlayGeometry(a: Node, b: Node): boolean {
  const samePosition = a.position.x === b.position.x && a.position.y === b.position.y
  const sameSize = nodeNumberStyle(a, 'width') === nodeNumberStyle(b, 'width')
    && nodeNumberStyle(a, 'height') === nodeNumberStyle(b, 'height')
  const sameState = a.type === b.type
    && a.zIndex === b.zIndex
    && a.selectable === b.selectable
    && a.draggable === b.draggable
    && a.focusable === b.focusable
  const sameData = JSON.stringify(a.data ?? {}) === JSON.stringify(b.data ?? {})
  return samePosition && sameSize && sameState && sameData
}

/** Push outside siblings clear of every expanded wrapper's ACTUAL rect (member
 *  bbox + pads, the same rect the boundary is drawn from). Members of any wrapper
 *  and the actively-dragged node are excluded — so a wrapper's own children stay
 *  put and the user can still place a sibling by hand. Used by both the layout
 *  memo (on expand) and the live drag rebuild (so dragging a child outward, which
 *  grows the wrapper, slides overlapping siblings away in real time). */
/** Stable empty map for the no-workspace memo path (keeps effect deps quiet). */
const EMPTY_PRE_SHIFT_POSITIONS = new Map<string, { x: number; y: number }>()

/** Map expandedId → node ids whose saved position already includes that
 *  expansion's gap-shift (they were dragged while it was active). The expand
 *  pipeline must not move them for that box again — the stored coordinate is
 *  the live one, and re-shifting builds edges for a phantom position. */
function buildShiftExemptMap(view: View | undefined): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  if (!view) return map
  for (const el of view.elements) {
    if (!el.shiftExempt?.length) continue
    for (const expandedId of el.shiftExempt) {
      let ids = map.get(expandedId)
      if (!ids) { ids = new Set(); map.set(expandedId, ids) }
      ids.add(el.id)
    }
  }
  return map
}

function pushSiblingsClearOfWrappers(
  contentNodes: Node[],
  expandedIds: Set<string>,
  workspace: Workspace,
  direction: string,
  draggedId?: string,
  shiftExempt?: Map<string, Set<string>>,
): Node[] {
  if (expandedIds.size === 0) return contentNodes
  const tData = useWorkspaceStore.getState().tableData
  const realRects = computeExpandBoundaryRects(contentNodes, expandedIds, workspace, tData)
  if (realRects.size === 0) return contentNodes

  const axis = axisForDirection(direction)
  const parentOf = buildParentMap(workspace, tData)
  const hasExpandedAncestor = (id: string): boolean => {
    let cur = parentOf.get(id)
    while (cur !== undefined) {
      if (expandedIds.has(cur)) return true
      cur = parentOf.get(cur)
    }
    return false
  }
  const excludeIds = new Set(
    contentNodes
      .filter((n) => expandedIds.has(n.id) || hasExpandedAncestor(n.id))
      .map((n) => n.id),
  )
  if (draggedId) excludeIds.add(draggedId)

  let pushed = contentNodes.map((n) => ({
    id: n.id,
    position: n.position,
    width: n.measured?.width ?? (Number(n.style?.width) || 200),
    height: n.measured?.height ?? (Number(n.style?.height) || 100),
  }))
  for (const [expandedId, rect] of realRects) {
    const exempt = shiftExempt?.get(expandedId)
    const exclude = exempt && exempt.size > 0 ? new Set([...excludeIds, ...exempt]) : excludeIds
    pushed = gapShiftCrossRect(pushed, rect, axis, exclude)
  }
  const pushedById = new Map(pushed.map((n) => [n.id, n.position]))
  return contentNodes.map((n) => ({ ...n, position: pushedById.get(n.id) ?? n.position }))
}

function rebuildNodesWithOverlays(workspace: Workspace, view: View | undefined, nodes: Node[], expandedIds: Set<string> = new Set(), draggedId?: string): Node[] {
  const rawContent = nodes.filter((n) => !isOverlayNode(n))
  // Push outside siblings clear of any wrapper grown by a dragged-out child, so
  // overlays (and the returned content) reflect the final positions.
  const contentOnly = pushSiblingsClearOfWrappers(rawContent, expandedIds, workspace, view?.autoLayout?.direction ?? 'TB', draggedId, buildShiftExemptMap(view))
  const previousOverlays = new Map(nodes.filter(isOverlayNode).map((n) => [n.id, n]))
  const boundaryClusters = view ? buildBoundaryLayoutClusters(workspace, view) : []
  const updatedGroups = buildGroupNodes(workspace, workspace.model.groups, contentOnly, boundaryClusters)
  const updatedBoundaries = view ? buildBoundaryNodes(workspace, view, contentOnly, updatedGroups) : []
  const updatedExpandBoundaries = buildExpandBoundaryNodes(contentOnly, expandedIds, workspace, useWorkspaceStore.getState().tableData)
  const updatedFrames = buildFrameNodes(workspace.model.frames)
  const overlays = [...updatedFrames, ...updatedBoundaries, ...updatedExpandBoundaries, ...updatedGroups].map((overlay) => {
    const previous = previousOverlays.get(overlay.id)
    return previous && sameOverlayGeometry(previous, overlay) ? previous : overlay
  })
  return [...overlays, ...contentOnly]
}

function carryForwardMeasurements(nodes: Node[], measuredNodes: Node[]): Node[] {
  const measuredById = new Map<string, { width?: number; height?: number }>()
  for (const node of measuredNodes) {
    if (node.measured?.width && node.measured?.height) measuredById.set(node.id, node.measured)
  }
  if (measuredById.size === 0) return nodes
  return nodes.map((node) => {
    const measured = measuredById.get(node.id)
    return measured ? { ...node, measured } : node
  })
}

// Constant style for the zero-size SVG that holds the arrow marker definition.
// Hoisted so React never re-creates it on render.
const MARKER_SVG_STYLE: React.CSSProperties = { position: 'absolute', width: 0, height: 0, overflow: 'hidden' }


export default function Canvas() {
  const workspace = useWorkspaceStore((s) => s.workspace)
  const activeViewKey = useWorkspaceStore((s) => s.activeViewKey)
  const expandedElementIds = useWorkspaceStore((s) => s.expandedElementIds)
  const tableData = useWorkspaceStore((s) => s.tableData)
  const fkEdgesState = useWorkspaceStore((s) => s.fkEdges)
  const selectElements = useWorkspaceStore((s) => s.selectElements)
  const multiSelectMode = useWorkspaceStore((s) => s.multiSelectMode)
  const drawFrameMode = useWorkspaceStore((s) => s.drawFrameMode)
  const setDrawFrameMode = useWorkspaceStore((s) => s.setDrawFrameMode)
  const addFrame = useWorkspaceStore((s) => s.addFrame)
  const updateFrame = useWorkspaceStore((s) => s.updateFrame)
  const selectRelationship = useWorkspaceStore((s) => s.selectRelationship)
  const selectGroup = useWorkspaceStore((s) => s.selectGroup)
  const clearSelection = useWorkspaceStore((s) => s.clearSelection)
  const storeSelectedElementIds = useWorkspaceStore((s) => s.selectedElementIds)
  const storeSelectedRelationshipId = useWorkspaceStore((s) => s.selectedRelationshipId)
  const storeSelectedGroupId = useWorkspaceStore((s) => s.selectedGroupId)
  const updateNodePosition = useWorkspaceStore((s) => s.updateNodePosition)
  const updateExpandedChildPosition = useWorkspaceStore((s) => s.updateExpandedChildPosition)
  const updateNodePositions = useWorkspaceStore((s) => s.updateNodePositions)
  const syncAutoLayoutPositions = useWorkspaceStore((s) => s.syncAutoLayoutPositions)
  const addRelationship = useWorkspaceStore((s) => s.addRelationship)
  const reconnectRelationship = useWorkspaceStore((s) => s.reconnectRelationship)
  const activeTagFilter = useWorkspaceStore((s) => s.activeTagFilter)
  const activeStatusFilter = useWorkspaceStore((s) => s.activeStatusFilter)
  const activeTechFilter = useWorkspaceStore((s) => s.activeTechFilter)
  const activeTeamFilter = useWorkspaceStore((s) => s.activeTeamFilter)
  const tagFilterMode = useWorkspaceStore((s) => s.tagFilterMode)
  const statusFilterMode = useWorkspaceStore((s) => s.statusFilterMode)
  const techFilterMode = useWorkspaceStore((s) => s.techFilterMode)
  const teamFilterMode = useWorkspaceStore((s) => s.teamFilterMode)
  const layoutVersion = useWorkspaceStore((s) => s.layoutVersion)
  const canvasGuideOpen = useWorkspaceStore((s) => s.canvasGuideOpen)
  const setCanvasGuideOpen = useWorkspaceStore((s) => s.setCanvasGuideOpen)

  const highlightFilters = useMemo<HighlightFilters>(() => ({
    tags: activeTagFilter,
    statuses: activeStatusFilter,
    techs: activeTechFilter,
    teams: activeTeamFilter,
    tagsMode: tagFilterMode,
    statusesMode: statusFilterMode,
    techsMode: techFilterMode,
    teamsMode: teamFilterMode,
  }), [activeTagFilter, activeStatusFilter, activeTechFilter, activeTeamFilter, tagFilterMode, statusFilterMode, techFilterMode, teamFilterMode])

  const minimapMode = useSettingsStore((s) => s.minimapMode)
  const snapToGrid = useSettingsStore((s) => s.snapToGrid)
  const colorTheme = useSettingsStore((s) => s.colorTheme)
  const canvasGuideDismissed = useSettingsStore((s) => s.canvasGuideDismissed)
  const updateSettings = useSettingsStore((s) => s.update)
  const themeStyles = THEMES[colorTheme]
  const themeCanvasBackground = THEME_CANVAS_BACKGROUNDS[colorTheme]
  const themeSelectionColor = THEME_SELECTION_COLORS[colorTheme]
  const themeEdgeColor = THEME_EDGE_COLORS[colorTheme]
  const isLightCanvas = isLightCanvasTheme(colorTheme)
  const reactFlowInstance = useReactFlow()
  const guideAutoOpened = useRef(false)

  useEffect(() => {
    if (!workspace || !activeViewKey || canvasGuideDismissed || guideAutoOpened.current) return
    guideAutoOpened.current = true
    setCanvasGuideOpen(true)
  }, [workspace, activeViewKey, canvasGuideDismissed, setCanvasGuideOpen])

  const closeCanvasGuide = useCallback(() => {
    setCanvasGuideOpen(false)
    updateSettings({ canvasGuideDismissed: true })
  }, [setCanvasGuideOpen, updateSettings])

  // Cascade canvas-related theme vars to document.documentElement so the
  // floating chrome (top pill, tool rail, inspector, etc.) — which is rendered
  // outside the canvas tree — can also read them.
  useEffect(() => {
    const root = document.documentElement
    const set = (key: string, value: string | null) => {
      if (value == null) root.style.removeProperty(key)
      else root.style.setProperty(key, value)
    }
    const labelColorOverride = THEME_LABEL_COLORS[colorTheme]
    const labelMutedOverride = THEME_LABEL_MUTED_COLORS[colorTheme]
    const boundaryBorder = colorTheme === 'highContrast'
      ? '#000000'
      : isLightCanvas
        ? 'color-mix(in srgb, var(--canvas-selection, var(--color-accent)) 42%, transparent)'
        : null
    set('--canvas-bg', themeCanvasBackground ?? null)
    set('--canvas-selection', themeSelectionColor)
    set('--canvas-label-color', labelColorOverride ?? (isLightCanvas ? '#1f2937' : 'var(--color-text-secondary)'))
    set('--canvas-label-muted', labelMutedOverride ?? (isLightCanvas ? '#475569' : 'var(--color-text-muted)'))
    set('--canvas-edge', themeEdgeColor ?? null)
    set('--canvas-boundary-border', boundaryBorder)
    set('--canvas-boundary-bg', isLightCanvas ? 'rgba(15, 23, 42, 0.012)' : null)
    set('--canvas-boundary-title', isLightCanvas ? 'var(--canvas-label-muted)' : null)
    set('--canvas-boundary-subtitle', isLightCanvas ? 'color-mix(in srgb, var(--canvas-label-muted) 74%, transparent)' : null)
    if (isLightCanvas) root.setAttribute('data-canvas-light', '')
    else root.removeAttribute('data-canvas-light')
    return () => {
      set('--canvas-bg', null)
      set('--canvas-selection', null)
      set('--canvas-label-color', null)
      set('--canvas-label-muted', null)
      set('--canvas-edge', null)
      set('--canvas-boundary-border', null)
      set('--canvas-boundary-bg', null)
      set('--canvas-boundary-title', null)
      set('--canvas-boundary-subtitle', null)
      root.removeAttribute('data-canvas-light')
    }
  }, [themeCanvasBackground, themeSelectionColor, themeEdgeColor, isLightCanvas, colorTheme])

  // Stable callback refs — avoid new function references every render which would
  // invalidate expensive useMemos that depend on them.
  // Uses zoomInto (not drillInto) so that clicking the zoom button on a system
  // with no container view prompts the user to create one instead of silently doing nothing.
  const stableDrillInto = useCallback((elementId: string) => {
    useWorkspaceStore.getState().zoomInto(elementId)
  }, [])


  // Space-to-pan
  const [spaceHeld, setSpaceHeld] = useState(false)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target as HTMLElement).matches('input, textarea, select, [contenteditable]')) {
        setSpaceHeld(true)
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [])

  const view = workspace && activeViewKey ? getActiveView(workspace, activeViewKey) : undefined

  // Compute a stable numeric fingerprint of the view structure so that
  // viewCountMap only recomputes when views are actually added/removed or
  // their element membership changes — not on every workspace clone
  // (e.g. element rename, tag change). Uses a 32-bit rolling hash instead
  // of building a giant string per store update; for typical workspaces this
  // is ~10-100x cheaper allocation-wise.
  const viewStructureKey = useWorkspaceStore((s) => {
    if (!s.workspace) return 0
    let h = 17
    for (const view of allViewsOf(s.workspace)) {
      // Mix in the key length and element count first so views with no
      // elements still differ when they're added/removed.
      h = (Math.imul(h, 31) + view.key.length) | 0
      h = (Math.imul(h, 31) + view.elements.length) | 0
      for (const el of view.elements) {
        // Hash one char from each id — cheap and order-sensitive.
        h = (Math.imul(h, 31) + el.id.charCodeAt(0)) | 0
      }
    }
    return h
  })
  const viewCountMap = useMemo(() => {
    if (!viewStructureKey) return new Map<string, number>()
    const ws = useWorkspaceStore.getState().workspace
    if (!ws) return new Map<string, number>()
    const map = new Map<string, number>()
    for (const v of allViewsOf(ws)) {
      for (const ve of v.elements) {
        map.set(ve.id, (map.get(ve.id) ?? 0) + 1)
      }
    }
    return map
  }, [viewStructureKey])

  const { initialNodes, initialEdges, preShiftPositions } = useMemo(() => {
    if (!workspace || !view) return { initialNodes: [], initialEdges: [], preShiftPositions: EMPTY_PRE_SHIFT_POSITIONS }
    const direction = view.autoLayout?.direction ?? 'TB'

    // 1. Build nodes with raw positions from view
    const drillableIds = buildDrillableSet(workspace)
    const rawNodes = buildNodes(workspace, view, stableDrillInto, highlightFilters, viewCountMap, drillableIds, themeStyles)
    const layoutNodes = carryForwardMeasurements(rawNodes, reactFlowInstance.getNodes())

    // 2. Build temporary edges (just source/target, no handles yet) for dagre
    const relationshipMap = buildRelationshipMap(workspace)
    const viewElementIds = new Set(view.elements.map(e => e.id))
    const tempEdges: Edge[] = []
    for (const vr of view.relationships) {
      const rel = relationshipMap.get(vr.id)
      if (!rel) continue
      if (!viewElementIds.has(rel.sourceId) || !viewElementIds.has(rel.destinationId)) continue
      tempEdges.push({ id: rel.id, source: rel.sourceId, target: rel.destinationId })
    }

    // 3. Auto-layout: position unpinned nodes, keep pinned ones.
    //    Pass every drawn boundary so dagre clusters members together and the
    //    post-layout spacing pass can keep rendered boundary boxes apart.
    const boundaryClusters = buildBoundaryLayoutClusters(workspace, view)
    const focalBoundaryId = view.type === 'container' ? view.softwareSystemId : view.type === 'component' ? view.containerId : undefined
    const boundaryInternalIds = new Set(boundaryClusters.find((cluster) => cluster.id === focalBoundaryId)?.elementIds ?? [])
    const laidOut = applyAutoLayout(layoutNodes, tempEdges, view, workspace.model.groups, direction, boundaryInternalIds, boundaryClusters)

    // 3b. Expand-in-place: replace expanded top-level nodes with their children,
    //     laid out inside the footprint the collapsed node occupied. First a
    //     sizing pass measures each expanded box's grown footprint, then we
    //     gap-shift siblings out of the way so the children don't overlap them,
    //     then we expand into the shifted layout.
    let expandedNodes = laidOut
    if (expandedElementIds.length > 0) {
      const expandCtx = {
        expandedIds: new Set(expandedElementIds),
        direction,
        relationships: workspace.model.relationships,
        styleIndex: buildElementStyleIndex(workspace, themeStyles),
        active: highlightActive(highlightFilters),
        filters: highlightFilters,
        drillableIds,
        onDrillIn: stableDrillInto,
        viewCountMap,
        tableData,
        fkEdges: fkEdgesState,
      }
      // Sizing pass: how much each top-level expanded box grows vs 200×100.
      const { growth } = expandComposite(laidOut, expandCtx)
      const axis = axisForDirection(direction)
      // Primary (flow) axis: open a gap so following ranks slide down/across,
      // plus EXPAND_MARGIN so the next rank isn't flush against the grown box.
      const primaryShifts = growth.map((g) => {
        const grow = axis === 'x' ? Math.max(0, g.width - 200) : Math.max(0, g.height - 100)
        return {
          expandedId: g.expandedId,
          delta: grow > 0 ? grow + EXPAND_MARGIN : 0,
          // Scope the flow-axis shift to nodes overlapping the grown box on the
          // cross axis — a sibling far beside the box needs no room and must
          // not be thrown down/across the canvas.
          grownCrossSize: axis === 'x' ? g.height : g.width,
        }
      })
      const layoutNodesForShift = laidOut.map((n) => ({
        id: n.id,
        position: n.position,
        width: n.measured?.width ?? (Number(n.style?.width) || 200),
        height: n.measured?.height ?? (Number(n.style?.height) || 100),
      }))
      // Nodes dragged while an expansion was active persisted their LIVE
      // (already-shifted) position — exempt them from that expansion's shifts
      // or the pipeline displaces them twice: edges then anchor to the phantom
      // position and the node teleports on the next structural rebuild.
      const shiftExempt = buildShiftExemptMap(view)
      let shifted = gapShiftMany(layoutNodesForShift, primaryShifts, axis, shiftExempt)
      // Cross axis: push any sibling that overlaps a grown box's footprint clear
      // of it. Covers same-rank neighbours the flow-axis shift never touched and
      // siblings the user dragged near/onto the box.
      for (const g of growth) {
        shifted = gapShiftCross(shifted, g.expandedId, g.width, g.height, axis, shiftExempt.get(g.expandedId))
      }
      const shiftedById = new Map(shifted.map((n) => [n.id, n.position]))
      const shiftedLaidOut = laidOut.map((n) => ({ ...n, position: shiftedById.get(n.id) ?? n.position }))
      expandedNodes = expandComposite(shiftedLaidOut, expandCtx).nodes

      // Override expanded-child positions the user has manually dragged. These
      // ride in view.expandedLayout (sidecar-persisted) as absolute coords and
      // must win over the recomputed subtree layout.
      const savedExpanded = new Map((view.expandedLayout ?? []).map((e) => [e.id, e]))
      if (savedExpanded.size > 0) {
        expandedNodes = expandedNodes.map((n) => {
          const saved = savedExpanded.get(n.id)
          return saved && saved.x !== undefined && saved.y !== undefined
            ? { ...n, position: { x: saved.x, y: saved.y } }
            : n
        })
      }

      // Final collision pass against the ACTUAL wrapper rects. The pre-expand
      // gapShiftCross sized the push from dagre's *predicted* growth, but the
      // rendered wrapper is sized to the real (possibly user-dragged) child
      // positions applied above — so a child dragged outward grows the wrapper
      // past the prediction and a sibling can stay overlapping it. Push any
      // sibling fully clear of each box's true rect (same source as the drawn
      // boundary). Members are excluded so a wrapper's own children aren't shoved
      // out of their own wrapper.
      expandedNodes = pushSiblingsClearOfWrappers(expandedNodes, new Set(expandedElementIds), workspace, direction, undefined, shiftExempt)
    }

    // 4. Build group background nodes and scope boundary using post-layout positions
    const groupNodes = buildGroupNodes(workspace, workspace.model.groups, expandedNodes, boundaryClusters)
    const boundaryNodes = buildBoundaryNodes(workspace, view, expandedNodes, groupNodes)
    const expandBoundaries = buildExpandBoundaryNodes(expandedNodes, new Set(expandedElementIds), workspace, tableData)
    const frameNodes = buildFrameNodes(workspace.model.frames)
    const overlayNodes = [...frameNodes, ...boundaryNodes, ...expandBoundaries, ...groupNodes]
    const allNodes = [...overlayNodes, ...expandedNodes]

    // 5. Build final edges using post-layout positions for handle routing.
    //    When anything is expanded, re-target relationships onto nearest visible
    //    ancestors (bundling fan-in to collapsed siblings).
    const modelEdges = expandedElementIds.length > 0
      ? buildCompositeEdges(workspace, allNodes, highlightFilters, tableData)
      : buildEdges(workspace, view, allNodes, highlightFilters)

    // 5b. FK edges between table nodes inside expanded Database containers.
    // Pass node positions for dynamic handle selection (computeHandlePair).
    const nodePosMap = new Map(allNodes.map(n => [n.id, n.position]))
    let fkEdges: Edge[] = []
    for (const cid of expandedElementIds) {
      const tables = tableData[cid]
      const manual = fkEdgesState[cid]
      if (tables && tables.length > 0) {
        const built = buildTableEdges(cid, tables, manual, nodePosMap)
        fkEdges = fkEdges.concat(built)
      }
    }
    const edges = [...modelEdges, ...fkEdges]

    // Pre-shift (dagre) positions, used to canonicalize missing view.elements
    // coordinates. The final node positions include the expansion gap-shift,
    // which the pipeline re-applies on every rebuild — persisting them would
    // shift those nodes twice.
    const preShift = new Map(laidOut.map((n) => [n.id, n.position]))

    return { initialNodes: allNodes, initialEdges: edges, preShiftPositions: preShift }
  }, [workspace, view, stableDrillInto, highlightFilters, viewCountMap, themeStyles, reactFlowInstance, expandedElementIds, tableData, fkEdgesState])

  // Canonicalize the initial dagre layout: write computed positions back to
  // view.elements for any element that doesn't already have a saved x/y.
  // Without this, view.elements positions stay undefined after initial layout,
  // so a subsequent add (e.g. a new Person with no edges) sees no "frozen"
  // siblings — applyAutoLayout falls back to a full dagre run, where the
  // disconnected new node ends up far off as its own component. Persisting
  // the initial layout makes those siblings frozen, letting the bbox-park
  // heuristic in applyAutoLayout drop the new node next to existing content.
  useEffect(() => {
    if (!view) return
    const updates = new Map<string, { x: number; y: number }>()
    for (const ve of view.elements) {
      if (ve.x !== undefined && ve.y !== undefined) continue
      // Canonicalize from the PRE-shift layout: view.elements coordinates are
      // pre-shift space (the expand pipeline re-applies its gap-shift on every
      // rebuild), so persisting a post-shift position would shift it twice.
      const pos = preShiftPositions.get(ve.id)
      if (pos) updates.set(ve.id, { x: pos.x, y: pos.y })
    }
    if (updates.size > 0) syncAutoLayoutPositions(view.key, updates)
  }, [preShiftPositions, view, syncAutoLayoutPositions])

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges)

  // Fit view — poll until all content nodes are measured, then call fitView.
  // Overlay nodes (boundary, groups) are excluded from the fit bounds since
  // they're larger than the content and would shift the center into empty space.
  const fitPending = useRef(false)
  // Store the RF instance from onInit — setViewport/fitView only work reliably
  // after onInit fires (panZoom is initialized). useReactFlow() returns a proxy
  // that may not have panZoom attached yet when called programmatically.
  const rfInitInstance = useRef<typeof reactFlowInstance | null>(null)
  // Keep stable refs so fitContentNodes (useCallback) always sees current values
  const workspaceRef = useRef(workspace)
  const viewRef = useRef(view)
  const expandedIdsRef = useRef<Set<string>>(new Set(expandedElementIds))
  useEffect(() => { workspaceRef.current = workspace }, [workspace])
  useEffect(() => { viewRef.current = view }, [view])
  useEffect(() => { expandedIdsRef.current = new Set(expandedElementIds) }, [expandedElementIds])

  // Rebuild group + boundary overlays using real measured node sizes. Polls
  // until React Flow has finished measuring; safe to call after any change
  // that mutates the group set or node sizes.
  //
  // Two sources of truth diverge here and we need to stitch them: positions
  // live in React state (`prev` inside the functional setNodes), measured
  // dimensions live in React Flow's internal store (rf.getNodes()). Reading
  // positions from rf produces a group rectangle that lags one render behind
  // the layout; reading measurements from prev gives undefined sizes (the
  // rebuild collapses to default 200x100).
  // Bound rAF polling so a measurement regression can't busy-loop forever.
  const rebuildAttempts = useRef(0)
  const MAX_MEASURE_ATTEMPTS = 60
  const rebuildOverlays = useCallback(() => {
    const rf = rfInitInstance.current ?? reactFlowInstance
    const contentNodes = rf.getNodes().filter(isContentFitNode)
    if (contentNodes.length === 0 || !contentNodes.every(n => n.measured?.width && n.measured?.height)) {
      if (rebuildAttempts.current++ < MAX_MEASURE_ATTEMPTS) {
        requestAnimationFrame(rebuildOverlays)
      }
      return
    }
    rebuildAttempts.current = 0
    const ws = workspaceRef.current
    const v = viewRef.current
    if (!ws) return
    const measuredById = new Map<string, { width?: number; height?: number }>()
    for (const n of rf.getNodes()) {
      if (n.measured?.width && n.measured?.height) measuredById.set(n.id, n.measured)
    }
    setNodes((prev) => {
      const contentOnly = prev
        .filter(n => !n.id.startsWith('group-') && !n.id.startsWith('__scope_boundary__') && !n.id.startsWith(EXPAND_BOUNDARY_PREFIX))
        .map(n => ({ ...n, measured: measuredById.get(n.id) ?? n.measured }))
      return rebuildNodesWithOverlays(ws, v, contentOnly, expandedIdsRef.current)
    })
  }, [reactFlowInstance, setNodes])

  const fitAttempts = useRef(0)
  // The IDs we're expecting to fit to. Set by the sync effect on a structural
  // change. Prevents a race where the rAF fires before React has committed
  // setNodes, so rf.getNodes() still returns the previous view's nodes.
  const expectedFitIds = useRef<Set<string> | null>(null)
  const fitContentNodes = useCallback(() => {
    if (!fitPending.current) return

    const tryAgain = () => {
      if (fitAttempts.current++ < MAX_MEASURE_ATTEMPTS) requestAnimationFrame(fitContentNodes)
      else { fitPending.current = false; fitAttempts.current = 0; expectedFitIds.current = null }
    }

    // React Flow's useReactFlow() returns a proxy that silently no-ops
    // setViewport/fitView until onInit fires (panZoom is initialized). If we
    // race ahead of onInit on a view switch, the fit appears to succeed but
    // the viewport never moves. Wait for the real instance before proceeding.
    const rf = rfInitInstance.current
    if (!rf) { tryAgain(); return }

    // Check: canvas DOM must be full-size
    const el = document.querySelector('.react-flow') as HTMLElement | null
    if (!el) { tryAgain(); return }
    const { width, height } = el.getBoundingClientRect()
    if (width < 200 || height < 200) { tryAgain(); return }

    // Check: React Flow's current node set matches what we scheduled the fit
    // for. Without this, a rAF fired right after setNodes can see the PREVIOUS
    // view's nodes (already measured) and fit to the wrong bounds.
    const fitNodes = getViewportFitNodes(rf.getNodes())
    const expected = expectedFitIds.current
    if (expected) {
      const seen = new Set(fitNodes.map(n => n.id))
      if (seen.size !== expected.size) { tryAgain(); return }
      for (const id of expected) {
        if (!seen.has(id)) { tryAgain(); return }
      }
    }

    // Check: all fit target nodes must be measured. Empty scoped views fit to
    // their boundary so the user sees the scope they are about to fill.
    if (fitNodes.length === 0 || !fitNodes.every(n => n.measured?.width && n.measured?.height)) {
      tryAgain()
      return
    }
    fitAttempts.current = 0
    expectedFitIds.current = null

    fitPending.current = false
    // Rebuild overlays first so the bbox is correct before refitting.
    rebuildOverlays()

    fitNodesToViewport(rf, fitNodes)
  }, [rebuildOverlays])

  // Sync nodes/edges when workspace changes.
  //
  // Fit-on-load policy: only fit the viewport the FIRST time a view is shown
  // in this session, or when a structural change to that view has happened
  // since its last fit (elementCount or layoutVersion changed, e.g. via add
  // element / reset & relayout). Returning to a view you've already visited
  // at the same element count and layout version preserves the current
  // viewport — the user's pan/zoom from the previous view is kept.
  //
  // Drag-stop position saves must NOT cause refit. Non-structural changes
  // (rename, relationship add, style edit) only update edges and node data.
  const lastStructuralSignal = useRef<string>('')
  const fittedSignaturesByView = useRef<Map<string, string>>(new Map())
  // Pending viewport restore (set when entering a view that has a saved
  // viewport). Polled via rAF until the RF instance is ready, since onInit
  // may not have fired on the first frame after a view switch.
  const restorePending = useRef<{ viewport: { x: number; y: number; zoom: number } } | null>(null)
  const restoreAttempts = useRef(0)
  const tryRestoreViewport = useCallback(() => {
    const pending = restorePending.current
    if (!pending) return
    const rf = rfInitInstance.current
    if (!rf) {
      if (restoreAttempts.current++ < 30) requestAnimationFrame(tryRestoreViewport)
      else { restorePending.current = null; restoreAttempts.current = 0 }
      return
    }
    rf.setViewport(pending.viewport, { duration: 0 })
    restorePending.current = null
    restoreAttempts.current = 0
  }, [])

  useEffect(() => {
    // The content-node id set is included so expand-in-place child adds register
    // as structural: those use skipActiveView (they render via parent expansion,
    // not the active view), so view.elements.length stays flat. The node *count*
    // can also stay flat — adding the first child swaps the parent's hidden
    // placeholder node for the child — so we key off the actual node ids, which
    // do change. Without this the new child never reaches React Flow state.
    const nodeIdSignal = initialNodes.map((n) => n.id).join(',')
    const signal = `${activeViewKey}:${view?.elements.length ?? 0}:${layoutVersion}:${expandedElementIds.join(',')}:${nodeIdSignal}`
    if (signal !== lastStructuralSignal.current) {
      const prevSignal = lastStructuralSignal.current
      lastStructuralSignal.current = signal

      // Structural change for the current view — swap nodes and edges.
      setNodes(initialNodes)
      setEdges(initialEdges)

      // Decide whether to refit. Fit only when THIS view hasn't been fitted
      // yet in this session, or when its content has changed (element count
      // or layout version) since the last fit.
      const viewKey = activeViewKey ?? ''
      const viewSig = `${view?.elements.length ?? 0}:${layoutVersion}`
      const lastFitSig = fittedSignaturesByView.current.get(viewKey)

      // View-switch detection: the viewKey portion of the signal changed.
      // On view-switch, prefer a saved viewport over a fit-on-load so the user
      // returns to the pan/zoom they had on this view previously. Within-view
      // structural changes (layoutVersion bump, element add/remove) still fit.
      const prevViewKey = prevSignal ? prevSignal.split(':')[0] : ''
      const isViewSwitch = viewKey !== '' && prevViewKey !== viewKey
      if (isViewSwitch) {
        const saved = loadViewport(workspaceRef.current?.name, viewKey)
        if (saved) {
          // Mark this view as "fitted at this signature" so any subsequent
          // re-render of this effect within the same view doesn't kick off
          // a fit and override the restored viewport.
          fittedSignaturesByView.current.set(viewKey, viewSig)
          fitPending.current = false
          restorePending.current = { viewport: saved }
          restoreAttempts.current = 0
          requestAnimationFrame(tryRestoreViewport)
          requestAnimationFrame(rebuildOverlays)
          return
        }
      }

      if (viewKey && lastFitSig !== viewSig) {
        fittedSignaturesByView.current.set(viewKey, viewSig)
        expectedFitIds.current = new Set(getViewportFitNodes(initialNodes).map((n) => n.id))
        fitPending.current = true
        fitAttempts.current = 0
        requestAnimationFrame(fitContentNodes)
      } else {
        // Already fitted this view at this signature — just refresh overlays
        // against the new node positions without touching the viewport.
        requestAnimationFrame(rebuildOverlays)
      }
    } else {
      // Non-structural change (e.g. new relationship, style update, rename).
      // Only update edges and refresh node data without replacing positions.
      setEdges(initialEdges)
      setNodes((prev) => {
        const byId = new Map(initialNodes.map(n => [n.id, n]))
        return prev.map(n => {
          const next = byId.get(n.id)
          return next ? { ...n, data: next.data, className: next.className } : n
        })
      })
      requestAnimationFrame(rebuildOverlays)
    }
  }, [initialNodes, initialEdges, setNodes, setEdges, fitContentNodes, rebuildOverlays, activeViewKey, view, layoutVersion, tryRestoreViewport])

  // Reconcile RF's internal `selected` flag with the store. Without this, an
  // outside-click that clears the store selection (e.g. clicking a filter chip
  // in the bottom strip dismisses the inspector via FloatingInspector's outside
  // listener) leaves the node still marked `selected: true` inside RF — so the
  // next click on that node is a no-op (RF sees no change → no onSelectionChange
  // → inspector never reopens).
  useEffect(() => {
    const elIds = new Set(storeSelectedElementIds)
    setNodes((prev) => {
      let changed = false
      const next = prev.map((n) => {
        const shouldBeSelected = n.id.startsWith('group-')
          ? storeSelectedGroupId === n.id.slice(6)
          : isScopeBoundaryNode(n)
            ? false
            : elIds.has(n.id)
        if (!!n.selected === shouldBeSelected) return n
        changed = true
        return { ...n, selected: shouldBeSelected }
      })
      return changed ? next : prev
    })
    setEdges((prev) => {
      let changed = false
      const next = prev.map((e) => {
        const shouldBeSelected = e.id === storeSelectedRelationshipId
        if (!!e.selected === shouldBeSelected) return e
        changed = true
        return { ...e, selected: shouldBeSelected }
      })
      return changed ? next : prev
    })
  }, [storeSelectedElementIds, storeSelectedRelationshipId, storeSelectedGroupId, setNodes, setEdges])

  const handleNodesChange = useCallback((changes: Parameters<typeof onNodesChange>[0]) => {
    onNodesChange(changes)
    if (fitPending.current) {
      requestAnimationFrame(fitContentNodes)
    }
    // When content nodes get measured/resized, rebuild group/boundary overlays
    // so they wrap the actual rendered sizes, not the 200×100 dagre defaults.
    if (changes.some(c => c.type === 'dimensions' && 'id' in c && !(c.id as string).startsWith('group-') && !(c.id as string).startsWith('__scope_boundary__') && !(c.id as string).startsWith(EXPAND_BOUNDARY_PREFIX))) {
      requestAnimationFrame(rebuildOverlays)
    }
  }, [onNodesChange, fitContentNodes, rebuildOverlays])

  // Center view on newly created element
  const focusElementId = useWorkspaceStore((s) => s.focusElementId)
  const clearFocusElement = useWorkspaceStore((s) => s.clearFocusElement)
  useEffect(() => {
    if (!focusElementId) return
    clearFocusElement()
    // Wait a frame for React Flow to render the new node
    requestAnimationFrame(() => {
      const node = reactFlowInstance.getNode(focusElementId)
      if (node) {
        reactFlowInstance.setCenter(
          node.position.x + (node.measured?.width ?? 200) / 2,
          node.position.y + (node.measured?.height ?? 100) / 2,
          { duration: 300, zoom: reactFlowInstance.getZoom() },
        )
      }
    })
  }, [focusElementId, clearFocusElement, reactFlowInstance])

  // Suppress inspector opening during drag (works on touch too).
  // onSelectionChange fires at touch-start before any movement, so we schedule
  // the selectElements call and cancel it if onNodeDrag fires first.
  const isDragging = useRef(false)
  const inspectorTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const selectionGestureActive = useRef(false)
  const pendingSelectionIds = useRef<string[] | null>(null)
  const shiftKeyDown = useRef(false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Shift') shiftKeyDown.current = true
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift') shiftKeyDown.current = false
    }
    const reset = () => { shiftKeyDown.current = false }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', reset)
    }
  }, [])

  // Per-drag context for moving a group/boundary as a unit. These overlay
  // shapes are derived from their members, so dragging them translates the
  // member nodes and persists those positions.
  const overlayDragRef = useRef<{
    nodeId: string
    nodeStart: { x: number; y: number }
    memberStart: Map<string, { x: number; y: number }>
    persistedMemberIds: Set<string>
    /** When true, members are expand-in-place children — persist their absolute
     *  positions into view.expandedLayout, not view.elements. */
    expandedChildren: boolean
  } | null>(null)

  const onNodeDragStart = useCallback((_event: MouseEvent | TouchEvent, node: Node) => {
    isDragging.current = false
    let memberSet: Set<string> | null = null
    let expandedChildren = false

    if (node.id.startsWith('group-')) {
      const groupId = node.id.slice(6)
      const ws = workspaceRef.current
      const group = ws?.model.groups.find((g) => g.id === groupId)
      if (!group) { overlayDragRef.current = null; return }
      memberSet = new Set(group.elementIds)
    } else if (node.id.startsWith(EXPAND_BOUNDARY_PREFIX)) {
      const elementId = node.id.slice(EXPAND_BOUNDARY_PREFIX.length)
      memberSet = getExpandBoundaryMemberIds(workspaceRef.current, elementId, useWorkspaceStore.getState().tableData)
      expandedChildren = true
    } else if (isScopeBoundaryNode(node)) {
      memberSet = getBoundaryMemberIds(workspaceRef.current, viewRef.current, node.id)
    } else {
      overlayDragRef.current = null
      return
    }

    const persistedMemberIds = new Set(memberSet)
    const dragMemberIds = new Set(memberSet)
    for (const groupNodeId of getNestedGroupNodeIds(workspaceRef.current, memberSet, node.id)) {
      dragMemberIds.add(groupNodeId)
    }

    const memberStart = new Map<string, { x: number; y: number }>()
    for (const n of reactFlowInstance.getNodes()) {
      if (dragMemberIds.has(n.id)) memberStart.set(n.id, { x: n.position.x, y: n.position.y })
    }
    overlayDragRef.current = {
      nodeId: node.id,
      nodeStart: { x: node.position.x, y: node.position.y },
      memberStart,
      persistedMemberIds,
      expandedChildren,
    }
  }, [reactFlowInstance])

  const onNodeDrag = useCallback((_event: MouseEvent | TouchEvent, node: Node) => {
    isDragging.current = true
    if (inspectorTimer.current) {
      clearTimeout(inspectorTimer.current)
      inspectorTimer.current = null
    }
    const ctx = overlayDragRef.current
    if (ctx && node.id === ctx.nodeId) {
      // Translate every member by the same delta the overlay has been dragged.
      // Reading from the captured member-start map keeps the deltas exact
      // even if RF batches multiple drag frames before flushing.
      const dx = node.position.x - ctx.nodeStart.x
      const dy = node.position.y - ctx.nodeStart.y
      setNodes((prev) => {
        const moved = prev.map((n) => {
          const start = ctx.memberStart.get(n.id)
          if (!start) return n
          return { ...n, position: { x: start.x + dx, y: start.y + dy } }
        })
        const ws = workspaceRef.current
        if (!ws || ctx.memberStart.size === 0) return moved
        return rebuildNodesWithOverlays(ws, viewRef.current, moved, expandedIdsRef.current, ctx.nodeId)
      })
      return
    }

    const ws = workspaceRef.current
    if (!ws || isOverlayNode(node)) return
    setNodes((prev) => {
      const moved = prev.map((n) => n.id === node.id ? { ...n, position: node.position } : n)
      return rebuildNodesWithOverlays(ws, viewRef.current, moved, expandedIdsRef.current, node.id)
    })
  }, [setNodes])

  useEffect(() => {
    if (inspectorTimer.current) {
      clearTimeout(inspectorTimer.current)
      inspectorTimer.current = null
    }
    isDragging.current = false
  }, [activeViewKey])

  const onSelectionChange = useCallback(
    ({ nodes: selectedNodes, edges: selectedEdges }: OnSelectionChangeParams) => {
      // In multi-select mode, onNodeClick handles selection manually — ignore RF's selection events
      if (multiSelectModeRef.current) return

      const groupNodes = selectedNodes.filter(n => n.id.startsWith('group-'))
      const elementNodes = selectedNodes.filter(n => !n.id.startsWith('group-') && !n.id.startsWith('frame-') && !isScopeBoundaryNode(n))
      const selectElementNodes = (ids: string[]) => {
        const nextIds = [...ids]
        const selectedSet = new Set(nextIds)
        setNodes((prev) => {
          let changed = false
          const next = prev.map((n) => {
            const shouldBeSelected = !isOverlayNode(n) && selectedSet.has(n.id)
            if (!!n.selected === shouldBeSelected) return n
            changed = true
            return { ...n, selected: shouldBeSelected }
          })
          return changed ? next : prev
        })
        selectElements(nextIds)
      }

      if (groupNodes.length > 0 && elementNodes.length > 0) {
        const ids = elementNodes.map((n) => n.id)
        if (selectionGestureActive.current) {
          pendingSelectionIds.current = ids
          return
        }
        if (inspectorTimer.current) { clearTimeout(inspectorTimer.current); inspectorTimer.current = null }
        selectElementNodes(ids)
        return
      }

      if (groupNodes.length > 0 && shiftKeyDown.current && useWorkspaceStore.getState().selectedElementIds.length > 0) {
        if (inspectorTimer.current) { clearTimeout(inspectorTimer.current); inspectorTimer.current = null }
        selectElementNodes(useWorkspaceStore.getState().selectedElementIds)
        return
      }

      if (groupNodes.length > 0) {
        // Defer group selection on the same 120ms / isDragging-cancel pattern
        // we use for elements. Without this, pressing a group on a phone
        // immediately pops the inspector — a tap-and-drag (long-press to move
        // the cluster) selects-then-drags, leaving the inspector flashing
        // open before the drag suppresses it.
        const groupId = groupNodes[0].id.slice(6) // strip 'group-' prefix
        if (inspectorTimer.current) clearTimeout(inspectorTimer.current)
        inspectorTimer.current = setTimeout(() => {
          inspectorTimer.current = null
          if (!isDragging.current) selectGroup(groupId)
        }, 120)
      } else if (elementNodes.length > 0) {
        const ids = elementNodes.map((n) => n.id)
        if (selectionGestureActive.current) {
          pendingSelectionIds.current = ids
          return
        }
        // If multiple nodes selected (shift+click or rubber-band), apply immediately — no delay
        if (ids.length > 1) {
          if (inspectorTimer.current) { clearTimeout(inspectorTimer.current); inspectorTimer.current = null }
          selectElementNodes(ids)
          return
        }
        // Single node: defer opening the inspector — cancel if a drag starts within 120ms
        if (inspectorTimer.current) clearTimeout(inspectorTimer.current)
        inspectorTimer.current = setTimeout(() => {
          inspectorTimer.current = null
          if (!isDragging.current) selectElements(ids)
        }, 120)
      } else if (selectedEdges.length > 0) {
        const edgeData = selectedEdges[0].data as { relationship?: { id: string } } | undefined
        if (edgeData?.relationship) selectRelationship(edgeData.relationship.id)
      }
      // Do NOT clear selection here — clicking inspector inputs causes React Flow
      // to report empty selection. Clearing is handled by onPaneClick instead.
    },
    [selectElements, selectRelationship, selectGroup, setNodes],
  )

  const onSelectionStart = useCallback(() => {
    selectionGestureActive.current = true
    pendingSelectionIds.current = null
    if (inspectorTimer.current) {
      clearTimeout(inspectorTimer.current)
      inspectorTimer.current = null
    }
  }, [])

  const onSelectionEnd = useCallback(() => {
    selectionGestureActive.current = false
    requestAnimationFrame(() => {
      const ids = reactFlowInstance.getNodes()
        .filter((node) => node.selected && !isOverlayNode(node))
        .map((node) => node.id)
      const finalIds = ids.length > 0 ? ids : pendingSelectionIds.current
      pendingSelectionIds.current = null
      if (finalIds && finalIds.length > 0) selectElements(finalIds)
    })
  }, [reactFlowInstance, selectElements])

  // Show minimap only while panning/zooming
  const [minimapVisible, setMinimapVisible] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(null)

  const minimapStyle = useMemo<React.CSSProperties>(() => ({
    backgroundColor: 'var(--color-surface-1)',
    opacity: minimapMode === 'always' || minimapVisible ? 1 : 0,
    transition: 'opacity 300ms ease',
    pointerEvents: minimapMode === 'always' || minimapVisible ? 'auto' : 'none',
  }), [minimapMode, minimapVisible])

  const onMoveStart = useCallback(() => {
    setMinimapVisible(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
  }, [])

  const onMoveEnd = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setMinimapVisible(false), 1500)
    // Persist current viewport per-view so re-entering this view restores
    // the user's last pan/zoom instead of inheriting the prior view's state.
    const rf = rfInitInstance.current
    if (rf && activeViewKey) {
      saveViewport(workspaceRef.current?.name, activeViewKey, rf.getViewport())
    }
  }, [activeViewKey])

  const multiSelectModeRef = useRef(multiSelectMode)
  useEffect(() => { multiSelectModeRef.current = multiSelectMode }, [multiSelectMode])

  const onNodeClick = useCallback(
    (event: React.MouseEvent, node: Node) => {
      // Let shift+click go through onSelectionChange (RF handles multi-select natively)
      if (event.shiftKey) return
      if (!multiSelectModeRef.current) return
      if (node.id.startsWith('group-') || node.id.startsWith('frame-') || node.id.startsWith('__scope_boundary__')) return
      event.stopPropagation()
      // Toggle this node in both RF state and store
      setNodes((prev) =>
        prev.map((n) =>
          n.id === node.id ? { ...n, selected: !n.selected } : n
        )
      )
      const current = useWorkspaceStore.getState().selectedElementIds
      const isSelected = current.includes(node.id)
      const next = isSelected ? current.filter((id) => id !== node.id) : [...current, node.id]
      useWorkspaceStore.setState({ selectedElementIds: next, selectedRelationshipId: null, selectedGroupId: null })
    },
    [setNodes],
  )

  const onNodeDoubleClick = useCallback(
    (_event: React.MouseEvent, node: Node) => {
      if (node.id.startsWith('group-') || node.id.startsWith('frame-') || isScopeBoundaryNode(node)) return
      if (inspectorTimer.current) {
        clearTimeout(inspectorTimer.current)
        inspectorTimer.current = null
      }
      // zoomInto handles both cases: navigate to existing child view, or prompt
      // to create one if none exists. Internally no-ops if the element has no
      // children (person/component/etc.).
      useWorkspaceStore.getState().zoomInto(node.id)
    },
    [],
  )

  // Double-click an edge → edit its description inline on the canvas
  // (RelationshipEdge renders the editor when its id matches).
  const onEdgeDoubleClick = useCallback(
    (_event: React.MouseEvent, edge: { id: string }) => {
      useWorkspaceStore.getState().setEditingRelationship(edge.id)
    },
    [],
  )

  const onNodeDragStop = useCallback(
    (_event: MouseEvent | TouchEvent, node: Node) => {
      let shouldRebuildOverlays = true
      const ctx = overlayDragRef.current
      if (node.id.startsWith('frame-')) {
        // A frame's rect is independent geometry, not derived from members —
        // persist its own position only. Captured elementIds are untouched,
        // so members never move or get reparented.
        updateFrame(node.id.slice(6), { x: node.position.x, y: node.position.y })
        shouldRebuildOverlays = false
      } else if (ctx && node.id === ctx.nodeId) {
        // Persist every member at its final dragged position, then drop the
        // drag context. Reading positions from the live RF state guarantees
        // we capture whatever the last onNodeDrag wrote.
        const dx = node.position.x - ctx.nodeStart.x
        const dy = node.position.y - ctx.nodeStart.y
        const updates: { id: string; x: number; y: number }[] = []
        for (const [id, start] of ctx.memberStart) {
          if (!ctx.persistedMemberIds.has(id)) continue
          updates.push({ id, x: start.x + dx, y: start.y + dy })
        }
        if (updates.length > 0) {
          if (ctx.expandedChildren) {
            // Moving an expanded box: members are expand-in-place children.
            for (const u of updates) updateExpandedChildPosition(u.id, u.x, u.y)
          } else {
            updateNodePositions(updates)
          }
        }
        shouldRebuildOverlays = updates.length > 0
        overlayDragRef.current = null
      } else if (isScopeBoundaryNode(node)) {
        shouldRebuildOverlays = false
      } else if (isExpandedChildNode(node, viewRef.current, expandedIdsRef.current)) {
        // Expand-in-place children aren't in view.elements, so updateNodePosition
        // would silently no-op (and the drag would snap back on rebuild). Persist
        // their absolute position into view.expandedLayout instead.
        updateExpandedChildPosition(node.id, node.position.x, node.position.y)
      } else {
        updateNodePosition(node.id, node.position.x, node.position.y)
      }
      // Rebuild overlays immediately so group and scope bounds do not disappear
      // for a frame between the drag stop and the store-driven refresh.
      const ws = workspaceRef.current
      const v = viewRef.current
      if (ws && shouldRebuildOverlays) {
        setNodes(prev => {
          return rebuildNodesWithOverlays(ws, v, prev, expandedIdsRef.current)
        })
      }
      // Reset drag flag slightly after stop so any trailing onSelectionChange is still suppressed
      setTimeout(() => { isDragging.current = false }, 50)
    },
    [updateNodePosition, updateExpandedChildPosition, updateNodePositions, updateFrame, setNodes],
  )


  // Track recent connections to prevent duplicates from multiple handle matches.
  // ReactFlow can fire onConnect several times for the same drag when a node has
  // multiple handles — dedup only on the exact same direction (source→target).
  // We intentionally allow B→A right after A→B so bidirectional relationships work.
  const recentConnect = useRef<Set<string>>(new Set())

  // Block cross-level connections (e.g. a container shown via expand-in-place
  // dragged to a top-level system). React Flow calls this while dragging so the
  // invalid target never highlights; we re-check in onConnect as a backstop.
  const isValidConnection = useCallback(
    (connection: Connection | Edge) =>
      canConnectElements(workspaceRef.current, connection.source, connection.target),
    [],
  )

  const onConnect = useCallback(
    (connection: Connection) => {
      if (connection.source && connection.target && connection.source !== connection.target) {
        if (!canConnectElements(workspaceRef.current, connection.source, connection.target)) return
        const key = `${connection.source}->${connection.target}`
        if (recentConnect.current.has(key)) return
        recentConnect.current.add(key)
        setTimeout(() => { recentConnect.current.delete(key) }, 300)
        addRelationship(connection.source, connection.target)
      }
    },
    [addRelationship],
  )

  const onReconnect = useCallback(
    (oldEdge: Edge, newConnection: Connection) => {
      if (newConnection.source && newConnection.target) {
        const decision = fkReconnectDecision(oldEdge, newConnection)
        if (decision === 'block') return
        if (decision === 'reconnect-handle') {
          setEdges((eds) => reconnectEdge(oldEdge, newConnection, eds))
          return
        }
        if (!canConnectElements(workspaceRef.current, newConnection.source, newConnection.target)) return
        reconnectRelationship(oldEdge.id, newConnection.source, newConnection.target)
        setEdges((eds) => reconnectEdge(oldEdge, newConnection, eds))
      }
    },
    [reconnectRelationship, setEdges],
  )

  // Draw-frame mode: press-and-drag over the pane draws a rect; on release,
  // every node whose center falls inside becomes a captured member. A rect
  // with no captured centers is discarded. Either way the tool exits back to
  // normal select mode — this mirrors a one-shot draw tool, not a sticky one.
  const drawStartRef = useRef<{ x: number; y: number } | null>(null)
  const [drawPreviewRect, setDrawPreviewRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null)

  const onDrawPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drawStartRef.current = { x: e.clientX, y: e.clientY }
    const bounds = e.currentTarget.getBoundingClientRect()
    setDrawPreviewRect({ left: e.clientX - bounds.left, top: e.clientY - bounds.top, width: 0, height: 0 })
  }, [])

  const onDrawPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const start = drawStartRef.current
    if (!start) return
    const bounds = e.currentTarget.getBoundingClientRect()
    const left = Math.min(start.x, e.clientX) - bounds.left
    const top = Math.min(start.y, e.clientY) - bounds.top
    const width = Math.abs(e.clientX - start.x)
    const height = Math.abs(e.clientY - start.y)
    setDrawPreviewRect({ left, top, width, height })
  }, [])

  const onDrawPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const start = drawStartRef.current
    drawStartRef.current = null
    setDrawPreviewRect(null)
    setDrawFrameMode(false)
    if (!start) return

    const p1 = reactFlowInstance.screenToFlowPosition({ x: start.x, y: start.y })
    const p2 = reactFlowInstance.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    const x = Math.min(p1.x, p2.x)
    const y = Math.min(p1.y, p2.y)
    const w = Math.abs(p2.x - p1.x)
    const h = Math.abs(p2.y - p1.y)

    const elementIds = reactFlowInstance
      .getNodes()
      .filter((n) => !isOverlayNode(n))
      .filter((n) => {
        const nodeWidth = n.measured?.width ?? (Number(n.style?.width) || 200)
        const nodeHeight = n.measured?.height ?? (Number(n.style?.height) || 100)
        const cx = n.position.x + nodeWidth / 2
        const cy = n.position.y + nodeHeight / 2
        return cx >= x && cx <= x + w && cy >= y && cy <= y + h
      })
      .map((n) => n.id)

    if (elementIds.length === 0) return
    addFrame({ x, y, w, h, label: 'Frame', elementIds })
  }, [reactFlowInstance, setDrawFrameMode, addFrame])

  const onPaneClick = useCallback(() => {
    if (inspectorTimer.current) { clearTimeout(inspectorTimer.current); inspectorTimer.current = null }
    clearSelection()
    useWorkspaceStore.getState().clearTableSelection()
    useWorkspaceStore.getState().setEditingRelationship(null)
  }, [clearSelection])

  const onInit = useCallback((instance: typeof reactFlowInstance) => {
    rfInitInstance.current = instance
    if (fitPending.current) requestAnimationFrame(fitContentNodes)
  }, [fitContentNodes])

  // Empty state — no content nodes in this view
  const hasContentNodes = nodes.some(n => n.type !== 'group' && n.type !== 'boundary')
  const hasScopeBoundary = nodes.some(n => n.type === 'boundary')

  return (
    <div className="h-full w-full">
      {!hasContentNodes && !hasScopeBoundary && (
        <div
          style={{
            position: 'absolute', inset: 0, zIndex: 10,
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            pointerEvents: 'none', userSelect: 'none',
          }}
        >
          {/* Icon */}
          <svg width="48" height="40" viewBox="0 0 48 40" fill="none" style={{ opacity: 0.18, marginBottom: 16 }}>
            <rect x="1" y="1" width="20" height="14" rx="3" stroke="currentColor" strokeWidth="2"/>
            <rect x="27" y="1" width="20" height="14" rx="3" stroke="currentColor" strokeWidth="2"/>
            <rect x="1" y="25" width="20" height="14" rx="3" stroke="currentColor" strokeWidth="2"/>
            <rect x="27" y="25" width="20" height="14" rx="3" stroke="currentColor" strokeWidth="2"/>
            <line x1="21" y1="8" x2="27" y2="8" stroke="currentColor" strokeWidth="2"/>
            <line x1="21" y1="32" x2="27" y2="32" stroke="currentColor" strokeWidth="2"/>
            <line x1="24" y1="15" x2="24" y2="25" stroke="currentColor" strokeWidth="2"/>
          </svg>
          <span style={{ fontSize: 17, fontWeight: 600, color: 'var(--color-text-primary)', opacity: 0.55, marginBottom: 10 }}>
            Start building your diagram
          </span>
          <span style={{ fontSize: 13, color: 'var(--color-text-muted)', opacity: 0.7, display: 'flex', alignItems: 'center', gap: 6 }}>
            Press
            <kbd style={KBD_STYLE}>A</kbd>
            to add an element
            <span style={{ opacity: 0.5 }}>·</span>
            <kbd style={KBD_STYLE}>?</kbd>
            for shortcuts
          </span>
        </div>
      )}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onInit={onInit}
        onNodesChange={handleNodesChange}
        onEdgesChange={onEdgesChange}
        onSelectionChange={onSelectionChange}
        onSelectionStart={onSelectionStart}
        onSelectionEnd={onSelectionEnd}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onEdgeDoubleClick={onEdgeDoubleClick}
        onMoveStart={onMoveStart}
        onMoveEnd={onMoveEnd}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        onReconnect={onReconnect}
        onPaneClick={onPaneClick}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        proOptions={RF_PRO_OPTIONS}
        minZoom={0.1}
        maxZoom={2}
        snapToGrid={snapToGrid}
        snapGrid={RF_SNAP_GRID}
        connectionRadius={40}
        deleteKeyCode={null}
        panOnDrag={spaceHeld ? RF_PAN_ON_DRAG_SPACE : RF_PAN_ON_DRAG_DEFAULT}
        defaultEdgeOptions={RF_DEFAULT_EDGE_OPTIONS}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={32}
          size={1.5}
          color={isLightCanvas ? 'rgba(0,0,0,0.32)' : '#3a5274'}
        />
        {minimapMode !== 'never' && (
          <MiniMap
            nodeStrokeWidth={3}
            zoomable
            pannable
            style={minimapStyle}
          />
        )}
        {/* Custom arrow marker — zero-size so it doesn't occupy canvas space */}
        <svg style={MARKER_SVG_STYLE}>
          <defs>
            <marker
              id="c4-arrow"
              viewBox="0 0 10 10"
              refX="10"
              refY="5"
              markerWidth={8}
              markerHeight={8}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--canvas-edge, var(--color-edge))" />
            </marker>
            <marker
              id="c4-arrow-selected"
              viewBox="0 0 10 10"
              refX="10"
              refY="5"
              markerWidth={8}
              markerHeight={8}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--canvas-selection, var(--color-accent))" />
            </marker>
            <marker
              id="c4-arrow-fk"
              viewBox="0 0 10 10"
              refX="10"
              refY="5"
              markerWidth={8}
              markerHeight={8}
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--color-fk-edge, #6366f1)" />
            </marker>
            <marker
              id="c4-dot"
              viewBox="0 0 10 10"
              refX="5"
              refY="5"
              markerWidth={6}
              markerHeight={6}
            >
              <circle cx="5" cy="5" r="4" fill="var(--canvas-edge, var(--color-edge))" />
            </marker>
            <marker
              id="c4-dot-selected"
              viewBox="0 0 10 10"
              refX="5"
              refY="5"
              markerWidth={6}
              markerHeight={6}
            >
              <circle cx="5" cy="5" r="4" fill="var(--canvas-selection, var(--color-accent))" />
            </marker>
          </defs>
        </svg>
      </ReactFlow>
      {drawFrameMode && (
        <div
          data-testid="frame-draw-overlay"
          onPointerDown={onDrawPointerDown}
          onPointerMove={onDrawPointerMove}
          onPointerUp={onDrawPointerUp}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 40,
            cursor: 'crosshair',
            touchAction: 'none',
          }}
        >
          {drawPreviewRect && (
            <div
              style={{
                position: 'absolute',
                left: drawPreviewRect.left,
                top: drawPreviewRect.top,
                width: drawPreviewRect.width,
                height: drawPreviewRect.height,
                border: '2px dashed var(--color-accent)',
                background: 'var(--color-tint-accent-faint)',
                pointerEvents: 'none',
              }}
            />
          )}
        </div>
      )}
      {canvasGuideOpen && <CanvasGuide onClose={closeCanvasGuide} />}
    </div>
  )
}
