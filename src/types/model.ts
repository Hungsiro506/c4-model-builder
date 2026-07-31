// Core C4 model types — aligned with Structurizr workspace JSON schema

export type Location = 'Internal' | 'External' | 'Unspecified'
export type InteractionStyle = 'Synchronous' | 'Asynchronous'
export type LayoutDirection = 'TB' | 'BT' | 'LR' | 'RL'
export type ElementStatus = 'Live' | 'Planned' | 'Deprecated' | 'Removed'
export type LineStyle = 'Curved' | 'Straight' | 'Orthogonal'

// ─── Elements ────────────────────────────────────────────────────────

export interface BaseElement {
  id: string
  name: string
  description?: string
  tags: string[]
  properties: Record<string, string>
  url?: string
  status?: ElementStatus
  owner?: string
}

export interface Person extends BaseElement {
  type: 'person'
  location?: Location
}

export interface SoftwareSystem extends BaseElement {
  type: 'softwareSystem'
  location?: Location
  containers: Container[]
}

export interface Container extends BaseElement {
  type: 'container'
  technology?: string
  components: Component[]
}

export interface Component extends BaseElement {
  type: 'component'
  technology?: string
}

// ─── Database Tables (sidecar-only, never serialized to DSL) ──────────

export interface ColumnDef {
  /** Stable id assigned on parse or creation. Required for CRUD operations. */
  id?: string
  name: string
  type: string
  isPrimaryKey?: boolean
  isForeignKey?: boolean
  description?: string
}

export interface TableDef {
  id: string
  name: string
  columns: ColumnDef[]
  description?: string
}

/** Persisted FK edge between two tables within a Database container.
 *  Stored in sidecar only — never serialized to Structurizr DSL. */
export interface FkEdgeDef {
  id: string
  sourceTableId: string
  targetTableId: string
  sourceColumnId?: string
  targetColumnId?: string
  /** Visual path style. Defaults to 'Orthogonal' for ERD readability. */
  lineStyle?: LineStyle
}

// ─── Groups ────────────────────────────────────────────────────────────

export interface Group {
  id: string
  name: string
  elementIds: string[]
}

// ─── Frames (sidecar-only, never serialized to DSL) ────────────────────

/** Free-form drawn rectangle capturing a snapshot of node ids. Purely visual
 *  backdrop — never reparents or moves the captured elements. */
export interface Frame {
  id: string
  x: number
  y: number
  w: number
  h: number
  label: string
  elementIds: string[]
}

export type ModelElement = Person | SoftwareSystem | Container | Component

// ─── Relationships ───────────────────────────────────────────────────

export interface Relationship {
  id: string
  sourceId: string
  destinationId: string
  description?: string
  technology?: string
  interactionStyle?: InteractionStyle
  lineStyle?: LineStyle
  url?: string
  tags: string[]
  properties: Record<string, string>
}

// ─── Views ───────────────────────────────────────────────────────────

export type ViewType = 'systemLandscape' | 'systemContext' | 'container' | 'component'

export interface ElementInView {
  id: string
  x?: number
  y?: number
  /** True when the user has manually dragged this node */
  pinned?: boolean
  /** Expanded element ids whose expand-in-place gap-shift is already baked into
   *  x/y. Set when the node was dragged while those expansions were active:
   *  drag-stop persists the LIVE (post-shift) position, so the layout pipeline
   *  must not apply those expansions' gap-shift to this node again — doing so
   *  builds edges for a phantom position and teleports the node on the next
   *  structural rebuild. Sidecar-persisted, never serialized to DSL. */
  shiftExempt?: string[]
}

export interface RelationshipInView {
  id: string
}

export interface AutoLayout {
  direction: LayoutDirection
  rankSeparation?: number
  nodeSeparation?: number
}

export interface View {
  type: ViewType
  key: string
  /** True when `key` was synthesised by the parser because the DSL omitted one.
   *  The serializer skips emitting auto keys so the source DSL roundtrips
   *  byte-identical for views without explicit keys. */
  autoKey?: boolean
  /** True when this entire view was synthesised by the parser because the DSL
   *  defined no views at all. The serializer skips auto views so the source
   *  DSL roundtrips unchanged; users still see them on the canvas. */
  autoView?: boolean
  title?: string
  description?: string
  softwareSystemId?: string
  containerId?: string
  elements: ElementInView[]
  relationships: RelationshipInView[]
  autoLayout?: AutoLayout
  /** Absolute positions of expand-in-place children the user has dragged.
   *  View-scoped, sidecar-persisted, never serialized to DSL. Keyed by the
   *  child element id (NOT the wrapper boundary node id). */
  expandedLayout?: ElementInView[]
}

// ─── Styles ──────────────────────────────────────────────────────────

export interface ElementStyle {
  tag: string
  background?: string
  color?: string
  shape?: string
  fontSize?: number
  border?: string
  opacity?: number
  icon?: string
  stroke?: string
  strokeWidth?: number
}

export interface RelationshipStyle {
  tag: string
  color?: string
  thickness?: number
  dashed?: boolean
  fontSize?: number
  opacity?: number
}

export interface ViewConfiguration {
  styles: {
    elements: ElementStyle[]
    relationships: RelationshipStyle[]
  }
  themes?: string[]
}

// ─── Model ───────────────────────────────────────────────────────────

export interface Model {
  people: Person[]
  softwareSystems: SoftwareSystem[]
  relationships: Relationship[]
  groups: Group[]
  /** Sidecar-only, optional — omitted entirely when there are no frames. */
  frames?: Frame[]
}

// ─── Workspace ───────────────────────────────────────────────────────

export type WorkspaceScope = 'softwaresystem' | 'landscape' | 'none'

export interface Workspace {
  name?: string
  description?: string
  scope?: WorkspaceScope
  model: Model
  views: {
    systemLandscapeViews: View[]
    systemContextViews: View[]
    containerViews: View[]
    componentViews: View[]
    configuration: ViewConfiguration
  }
}
