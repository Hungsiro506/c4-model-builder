import { memo } from 'react'
import type { NodeProps } from '@xyflow/react'

interface FrameNodeData {
  label: string
  elementCount: number
}

function FrameNode({ data }: NodeProps & { data: FrameNodeData }) {
  return (
    <div
      className="c4-frame-node rounded-xl"
      style={{
        width: '100%',
        height: '100%',
        border: '2px dashed var(--color-border-hover)',
        background: 'var(--color-tint-accent-faint)',
        pointerEvents: 'none',
      }}
    >
      <span
        style={{
          position: 'absolute',
          top: 8,
          left: 12,
          fontSize: 11,
          fontWeight: 600,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          color: 'var(--color-text-muted)',
          opacity: 0.7,
          pointerEvents: 'none',
        }}
      >
        {data.label}
      </span>
    </div>
  )
}

export default memo(FrameNode)
