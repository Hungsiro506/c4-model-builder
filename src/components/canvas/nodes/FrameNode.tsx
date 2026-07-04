import { memo, useState, useRef, useEffect } from 'react'
import type { NodeProps } from '@xyflow/react'
import { NodeResizer } from '@xyflow/react'
import { Trash2 } from 'lucide-react'
import { useWorkspaceStore } from '@/store/workspace'

interface FrameNodeData {
  frameId: string
  label: string
  elementCount: number
}

function FrameNode({ data, selected }: NodeProps & { data: FrameNodeData }) {
  const { frameId, label, elementCount } = data
  const updateFrame = useWorkspaceStore((s) => s.updateFrame)
  const deleteFrame = useWorkspaceStore((s) => s.deleteFrame)
  const confirmDelete = useWorkspaceStore((s) => s.confirmDelete)

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(label)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (!editing) setDraft(label) }, [label, editing])

  const commit = () => {
    setEditing(false)
    const trimmed = draft.trim()
    if (trimmed && trimmed !== label) {
      updateFrame(frameId, { label: trimmed })
    } else {
      setDraft(label)
    }
  }

  return (
    <>
      <NodeResizer isVisible={selected} minWidth={80} minHeight={60} onResizeEnd={(_event, params) => {
        updateFrame(frameId, { x: params.x, y: params.y, w: params.width, h: params.height })
      }} />
      <div
        className="c4-frame-handle"
        style={{
          position: 'absolute',
          top: 8,
          left: 12,
          right: 12,
          zIndex: 1,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          pointerEvents: 'auto',
          cursor: 'grab',
          touchAction: 'none',
          userSelect: 'none',
        }}
      >
        {editing ? (
          <input
            ref={inputRef}
            className="nodrag"
            style={{
              flex: 1,
              fontSize: 11,
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              background: 'transparent',
              outline: 'none',
              border: 'none',
              borderBottom: '1px solid var(--color-accent)',
              color: 'var(--color-text-primary)',
            }}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); commit() }
              if (e.key === 'Escape') { setDraft(label); setEditing(false) }
              e.stopPropagation()
            }}
            onClick={(e) => e.stopPropagation()}
            aria-label="Rename frame"
          />
        ) : (
          <span
            data-testid="frame-label"
            style={{
              fontSize: 11,
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: 'var(--color-text-muted)',
              opacity: 0.7,
              cursor: 'text',
            }}
            onDoubleClick={(e) => { e.stopPropagation(); setEditing(true) }}
            title="Double-click to rename"
          >
            {label}
          </span>
        )}
        {elementCount > 0 && !editing && (
          <span style={{ fontSize: 10, color: 'var(--color-text-muted)' }}>{elementCount}</span>
        )}
        <button
          type="button"
          className="nodrag"
          aria-label="Delete frame"
          title="Delete frame"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            confirmDelete(`Delete frame "${label}"?`, () => deleteFrame(frameId))
          }}
          style={{
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'none',
            border: 'none',
            padding: 2,
            cursor: 'pointer',
            color: 'var(--color-text-muted)',
            opacity: 0.7,
          }}
        >
          <Trash2 size={11} />
        </button>
      </div>
      <div
        className="c4-frame-node rounded-xl"
        style={{
          width: '100%',
          height: '100%',
          border: selected
            ? '2px dashed color-mix(in srgb, var(--canvas-selection, var(--color-accent)) 68%, var(--color-border-hover))'
            : '2px dashed var(--color-border-hover)',
          background: 'var(--color-tint-accent-faint)',
          pointerEvents: 'none',
        }}
      />
    </>
  )
}

export default memo(FrameNode)
