import type {
  Workspace, ModelElement, Relationship, Group, Frame,
  ViewType, ElementStatus, TableDef, ColumnDef, FkEdgeDef,
} from '@/types/model'
import type { ScopeViolation } from '@/lib/scopeValidation'
export interface CascadeImpact {
  /** Top-level elements explicitly selected for deletion. */
  elementCount: number
  /** Names of those top-level elements (for the dialog body). */
  elementNames: string[]
  /** Containers that get deleted because their parent system is being removed. */
  descendantContainers: number
  /** Components that get deleted because their container (or its parent system) is being removed. */
  descendantComponents: number
  /** Relationships that lose at least one endpoint and get pruned. */
  relationships: number
  /** Scoped views (systemContext / container / component) that get removed because their scope element is gone. */
  scopedViews: number
}

export interface PendingDelete {
  message: string
  impact?: CascadeImpact
  onConfirm: () => void
}

// ─── Undo History ────────────────────────────────────────────────────

export const MAX_UNDO = 25

export interface UndoState {
  undoStack: Workspace[]
  redoStack: Workspace[]
}

// ─── Highlighter ─────────────────────────────────────────────────────

export type HighlighterFacet = 'tags' | 'status' | 'tech' | 'teams'

// ─── State Interface ─────────────────────────────────────────────────

export interface WorkspaceState extends UndoState {
  workspace: Workspace | null

  // Navigation
  activeViewKey: string | null
  viewHistory: string[]

  // Expand-in-place (semantic zoom): element ids expanded inline on the canvas.
  // Distinct from drillInto (which swaps views) — these stay in the same view and
  // reveal children in place. Order is insertion order so nested expands compose.
  expandedElementIds: string[]

  // Selection
  selectedElementIds: string[]
  selectedRelationshipId: string | null
  selectedGroupId: string | null

  // UI
  leftPanelOpen: boolean
  rightPanelOpen: boolean
  searchOpen: boolean
  commandPaletteOpen: boolean
  pendingDelete: PendingDelete | null
  confirmDelete: (
    payload: string | { message: string; impact?: CascadeImpact },
    onConfirm: () => void,
  ) => void
  cancelDelete: () => void
  /** Active zoom-in confirm prompt: shown when the user clicks zoom on an element
   *  that has children but no corresponding child view. */
  pendingZoomConfirm: { elementId: string; elementName: string; targetType: 'container' | 'component' } | null
  /** Optional defaults to pre-populate CreateViewDialog with, used by the zoom "Customize…" flow. */
  createViewDefaults: { type: ViewType; scopeId?: string } | null
  presentationMode: boolean
  lastSavedUndoLength: number
  setLastSavedUndoLength: (n: number) => void

  // Focus request — set to an element ID to center the canvas on it, then cleared
  focusElementId: string | null
  clearFocusElement: () => void

  // Canvas settings
  activeTagFilter: string[]
  activeStatusFilter: ElementStatus[]
  /** Multi-select tech filter — element matches if any of its technology tokens is in this set. */
  activeTechFilter: string[]
  activeTeamFilter: string[]
  /** Snapshot of filters that were active before a view-switch cleared them.
   *  Lets the UI offer a one-click restore. Null when there's nothing to restore. */
  lastClearedHighlightFilters: {
    activeTagFilter: string[]
    activeStatusFilter: ElementStatus[]
    activeTechFilter: string[]
    activeTeamFilter: string[]
  } | null
  minimapEnabled: boolean
  snapToGrid: boolean
  multiSelectMode: boolean
  setMultiSelectMode: (on: boolean) => void
  drawFrameMode: boolean
  setDrawFrameMode: (on: boolean) => void

  // Active filename for folder-based workspaces (e.g. 'bigbank.dsl')
  activeWorkspaceFilename: string | null
  setActiveWorkspaceFilename: (name: string | null) => void

  // Scope validation
  scopeViolations: ScopeViolation[]
  revalidateScope: () => void

  // Workspace lifecycle
  loadWorkspace: (workspace: Workspace, tableData?: Record<string, TableDef[]>, fkEdges?: Record<string, FkEdgeDef[]>) => void
  closeWorkspace: () => void
  updateWorkspaceMeta: (patch: { name?: string; description?: string }) => void

  // Navigation
  setActiveView: (key: string) => void
  drillInto: (elementId: string) => void
  /** Zoom into a drillable element. If a child view exists, navigate to it (like drillInto).
   *  Otherwise, set pendingZoomConfirm so the UI can prompt the user to create one. */
  zoomInto: (elementId: string) => void
  /** Accept the pending zoom confirm: create the target view and navigate to it. */
  confirmZoomCreate: () => void
  /** Dismiss the pending zoom confirm without creating a view. */
  cancelZoomConfirm: () => void
  /** Convert the pending zoom confirm into CreateViewDialog defaults + open the dialog
   *  (the "Customize…" escape hatch on the zoom confirm prompt). */
  openCreateViewFromZoom: () => void
  setCreateViewDefaults: (defaults: { type: ViewType; scopeId?: string } | null) => void
  navigateBack: () => void

  // Expand-in-place
  expandElement: (elementId: string) => void
  collapseElement: (elementId: string) => void
  toggleExpand: (elementId: string) => void

  // Selection
  selectElements: (ids: string[]) => void
  selectRelationship: (id: string) => void
  selectGroup: (id: string | null) => void
  clearSelection: () => void

  // Element CRUD
  addPerson: (name: string, position?: { x: number; y: number }, location?: 'Internal' | 'External') => string
  addSoftwareSystem: (name: string, position?: { x: number; y: number }, location?: 'Internal' | 'External') => string
  addContainer: (systemId: string, name: string, position?: { x: number; y: number }, extraTag?: string, opts?: { skipActiveView?: boolean }) => string
  addComponent: (containerId: string, name: string, position?: { x: number; y: number }, opts?: { skipActiveView?: boolean }) => string
  updateElement: (id: string, patch: Partial<Pick<ModelElement, 'name' | 'description' | 'tags' | 'status' | 'owner' | 'url'>> & { location?: 'Internal' | 'External' | 'Unspecified' }) => void
  /** Same as updateElement but does NOT push an undo entry — for live typing previews */
  updateElementLive: (id: string, patch: Partial<Pick<ModelElement, 'name' | 'description' | 'tags' | 'status' | 'owner' | 'url'>> & { location?: 'Internal' | 'External' | 'Unspecified', technology?: string }) => void
  updateElementTechnology: (id: string, technology: string) => void
  deleteElement: (id: string) => void
  deleteElements: (ids: string[]) => void
  duplicateElements: (ids: string[]) => string[]

  // Group CRUD
  addGroup: (name: string, elementIds?: string[]) => string
  updateGroup: (id: string, patch: Partial<Pick<Group, 'name' | 'elementIds'>>) => void
  deleteGroup: (id: string) => void

  // Frame CRUD (sidecar-only, never serialized to DSL)
  addFrame: (frame: Omit<Frame, 'id'>) => string
  updateFrame: (id: string, patch: Partial<Pick<Frame, 'x' | 'y' | 'w' | 'h' | 'label' | 'elementIds'>>) => void
  deleteFrame: (id: string) => void

  // Relationship CRUD
  addRelationship: (sourceId: string, destinationId: string, description?: string, technology?: string) => string
  updateRelationship: (id: string, patch: Partial<Pick<Relationship, 'description' | 'technology' | 'interactionStyle' | 'lineStyle' | 'url' | 'tags'>>) => void
  reconnectRelationship: (id: string, newSourceId: string, newTargetId: string) => void
  deleteRelationship: (id: string) => void

  // View management
  addView: (type: ViewType, scopeId?: string, title?: string) => string
  deleteView: (key: string) => void
  renameView: (key: string, title: string) => void
  duplicateView: (key: string) => string
  updateNodePosition: (nodeId: string, x: number, y: number) => void
  /** Persist the absolute position of a dragged expand-in-place child into the
   *  active view's expandedLayout (sidecar-backed). Expanded children are not in
   *  view.elements, so updateNodePosition is a no-op for them. */
  updateExpandedChildPosition: (nodeId: string, x: number, y: number) => void
  updateNodePositions: (updates: { id: string; x: number; y: number }[]) => void
  /** Fill in saved x/y for view elements that don't yet have positions. Used
   *  by Canvas to canonicalize the initial dagre layout so subsequent adds
   *  see existing nodes as "frozen" and don't trigger a full re-layout.
   *  Does NOT pin, push undo, or bump layoutVersion — purely a derivation. */
  syncAutoLayoutPositions: (viewKey: string, updates: Map<string, { x: number; y: number }>) => void

  // Undo/Redo
  undo: () => void
  redo: () => void
  canUndo: () => boolean
  canRedo: () => boolean

  // View element management
  toggleElementInView: (viewKey: string, elementId: string) => void
  removeElementsFromView: (viewKey: string, ids: string[]) => void
  setLayoutDirection: (viewKey: string, direction: 'TB' | 'BT' | 'LR' | 'RL') => void
  /** Reset all node positions and optionally change layout direction in a single undo step */
  resetAndRelayout: (viewKey: string, direction?: 'TB' | 'BT' | 'LR' | 'RL') => void

  // Layout epoch — increments on explicit relayout/direction change so Canvas can refit
  layoutVersion: number

  // Canvas settings
  setActiveTagFilter: (tags: string[]) => void
  toggleActiveTagFilter: (tag: string) => void
  setActiveStatusFilter: (statuses: ElementStatus[]) => void
  toggleActiveStatusFilter: (status: ElementStatus) => void
  setActiveTechFilter: (techs: string[]) => void
  toggleActiveTechFilter: (tech: string) => void
  setActiveTeamFilter: (teams: string[]) => void
  toggleActiveTeamFilter: (team: string) => void
  clearAllHighlightFilters: () => void
  /** Re-apply filters from `lastClearedHighlightFilters` and clear the stash. No-op if stash is null. */
  restoreHighlightFilters: () => void
  /** Drop the cleared-filters stash without restoring (user dismisses the affordance). */
  dismissClearedHighlightFiltersHint: () => void
  updateElementStyle: (style: import('@/types/model').ElementStyle) => void
  removeElementStyle: (tag: string) => void
  renameTag: (oldTag: string, newTag: string) => void
  removeTagGlobal: (tag: string) => void
  toggleMinimap: () => void
  toggleSnapToGrid: () => void

  // Views panel (floating)
  viewsPanelOpen: boolean
  setViewsPanelOpen: (open: boolean) => void
  toggleViewsPanel: () => void

  // UI toggles
  toggleLeftPanel: () => void
  toggleRightPanel: () => void
  setLeftPanelOpen: (open: boolean) => void
  setRightPanelOpen: (open: boolean) => void
  setSearchOpen: (open: boolean) => void
  setCommandPaletteOpen: (open: boolean) => void
  canvasSettingsOpen: boolean
  setCanvasSettingsOpen: (open: boolean) => void
  canvasGuideOpen: boolean
  setCanvasGuideOpen: (open: boolean) => void
  addElementPanelOpen: boolean
  setAddElementPanelOpen: (open: boolean) => void
  /** Relationship currently being edited inline on the canvas (double-click an
   *  edge to edit its description in place). Null when no inline edit is open. */
  editingRelationshipId: string | null
  setEditingRelationship: (id: string | null) => void
  /** Which Highlighter facet's flyout is currently open above the bottom bar.
   *  Null when no flyout is showing (bar still visible at minimal size). */
  highlighterOpenFacet: HighlighterFacet | null
  setHighlighterOpenFacet: (facet: HighlighterFacet | null) => void
  tagFilterMode: 'any' | 'all'
  statusFilterMode: 'any' | 'all'
  techFilterMode: 'any' | 'all'
  teamFilterMode: 'any' | 'all'
  setTagFilterMode: (mode: 'any' | 'all') => void
  setStatusFilterMode: (mode: 'any' | 'all') => void
  setTechFilterMode: (mode: 'any' | 'all') => void
  setTeamFilterMode: (mode: 'any' | 'all') => void
  createViewDialogOpen: boolean
  setCreateViewDialogOpen: (open: boolean) => void
  setPresentationMode: (on: boolean) => void

  // Database table view (sidecar-only, never serialized to DSL)
  /** Table definitions keyed by container ID. Sidecar-persisted. */
  tableData: Record<string, TableDef[]>
  /** Mermaid ERD text keyed by container ID. In-memory only, synced via re-apply. */
  mermaidText: Record<string, string>
  /** Currently selected table for right-panel editing (canvas-driven). */
  selectedTable: { containerId: string; tableId: string } | null

  // Table CRUD
  addTable: (containerId: string, name: string) => TableDef
  updateTable: (containerId: string, tableId: string, patch: Partial<Pick<TableDef, 'name' | 'description'>>) => void
  deleteTable: (containerId: string, tableId: string) => void
  addColumn: (containerId: string, tableId: string, name: string, type: string) => ColumnDef & { id: string }
  updateColumn: (containerId: string, tableId: string, columnId: string, patch: Partial<Pick<ColumnDef, 'name' | 'type' | 'isPrimaryKey' | 'isForeignKey' | 'description'>>) => void
  deleteColumn: (containerId: string, tableId: string, columnId: string) => void
  moveColumn: (containerId: string, tableId: string, columnId: string, toIndex: number) => void
  setTablesForContainer: (containerId: string, tables: TableDef[]) => void
  setMermaidText: (containerId: string, text: string) => void
  selectTable: (containerId: string, tableId: string) => void
  clearTableSelection: () => void

  /** FK edge definitions keyed by container ID. Sidecar-persisted. */
  fkEdges: Record<string, FkEdgeDef[]>
  addFkEdge: (containerId: string, sourceTableId: string, targetTableId: string, sourceColumnId?: string) => FkEdgeDef
  updateFkEdge: (containerId: string, fkEdgeId: string, patch: Partial<Pick<FkEdgeDef, 'sourceColumnId' | 'targetColumnId' | 'targetTableId' | 'lineStyle'>>) => void
  deleteFkEdge: (containerId: string, fkEdgeId: string) => void
}
