/** SVG marks drawn on the lanes. Colors are CSS values (custom properties), never literals. */
import type { AgentView } from './model.ts'
import type { Vendor } from './vendor.ts'

export const DOT_R = 4
const BEAD_R = 9
const LEAD_R = 10.5

export function seriesColor(series: number): string {
  return series === 0 ? 'var(--ag-quiet)' : `var(--ag-series-${String(series)})`
}

export function CommitDot({ x, y, color, merge, dim }: { x: number; y: number; color: string; merge: boolean; dim: boolean }) {
  return merge
    ? <circle className={dim ? 'ag-dim' : undefined} cx={x} cy={y} r={DOT_R - 0.75} fill="var(--ag-bg)" stroke={color} strokeWidth={1.5} />
    : <circle className={dim ? 'ag-dim' : undefined} cx={x} cy={y} r={DOT_R} fill={color} />
}

export function WorktreeMark({ x, y, color }: { x: number; y: number; color: string }) {
  return <rect x={x - 5.5} y={y - 5.5} width={11} height={11} rx={3} fill="var(--ag-band)" stroke={color} strokeWidth={1.6} />
}

/** The harness avatar of an agent, with its state around it (DESIGN.md "agent 状态"). */
export function AgentBead({ x, y, agent, lead, dim }: { x: number; y: number; agent: AgentView; lead: boolean; dim: boolean }) {
  const r = lead ? LEAD_R : BEAD_R
  const color = seriesColor(agent.vendor.series)
  const quiet = agent.state === 'done' || agent.state === 'idle'
  const ring = 2 * Math.PI * (r + 3.5)
  const bx = x + r * 0.72
  const by = y + r * 0.72
  return (
    <g className={`ag-bead is-${agent.state}${dim ? ' ag-dim' : ''}`}>
      {agent.state === 'waiting' && <circle className="ag-halo" cx={x} cy={y} r={r + 1} style={{ transformOrigin: `${String(x)}px ${String(y)}px` }} />}
      {agent.state === 'running' && (
        <circle
          className="ag-arc" cx={x} cy={y} r={r + 3.5} fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round"
          strokeDasharray={`${String(ring * 0.3)} ${String(ring)}`} style={{ transformOrigin: `${String(x)}px ${String(y)}px` }}
        />
      )}
      <circle cx={x} cy={y} r={r} fill={quiet ? 'var(--ag-bead-quiet)' : agent.state === 'waiting' ? 'var(--ag-waiting)' : color} />
      <text
        className="ag-bead-mark" x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize={lead ? 10 : 9}
        style={agent.state === 'waiting' ? { fill: 'var(--ag-on-waiting)' } : undefined}
      >
        {agent.vendor.mark}
      </text>
      {agent.state === 'waiting' && <Badge x={bx} y={by} fill="var(--ag-waiting)" ink="var(--ag-on-waiting)" d={`M${String(bx)} ${String(by - 2.4)}v2.6M${String(bx)} ${String(by + 2)}v.01`} />}
      {agent.state === 'done' && !agent.failed && <Badge x={bx} y={by} fill="var(--ag-done)" d={`M${String(bx - 2.2)} ${String(by)}l1.5 1.5 2.9-3`} />}
      {agent.failed && <Badge x={bx} y={by} fill="var(--ag-error)" d={`M${String(bx - 1.8)} ${String(by - 1.8)}l3.6 3.6M${String(bx + 1.8)} ${String(by - 1.8)}l-3.6 3.6`} />}
    </g>
  )
}

function Badge({ x, y, fill, d, ink = 'var(--ag-on-tone)' }: { x: number; y: number; fill: string; d: string; ink?: string }) {
  return (
    <>
      <circle cx={x} cy={y} r={5} fill={fill} stroke="var(--ag-band)" strokeWidth={1.5} />
      <path d={d} fill="none" stroke={ink} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </>
  )
}

/** A subagent: a small dot that pulses while it runs and turns into a gray ring when it is done. */
export function SubagentDot({ x, y, agent, dim }: { x: number; y: number; agent: AgentView; dim: boolean }) {
  const color = agent.state === 'waiting' ? 'var(--ag-waiting)' : seriesColor(agent.vendor.series)
  if (agent.state === 'done' || agent.state === 'idle') {
    return <circle className={dim ? 'ag-dim' : undefined} cx={x} cy={y} r={3.2} fill="var(--ag-band)" stroke="var(--ag-bead-quiet)" strokeWidth={1.4} />
  }
  return (
    <g className={`ag-subdot is-${agent.state}${dim ? ' ag-dim' : ''}`}>
      <circle className="ag-subdot-pulse" cx={x} cy={y} r={4} fill={color} style={{ transformOrigin: `${String(x)}px ${String(y)}px` }} />
      <circle cx={x} cy={y} r={3.6} fill={color} />
    </g>
  )
}

/** A letter avatar in HTML, for commit authors and filter chips. */
export function VendorAvatar({ vendor, size = 16 }: { vendor: Vendor; size?: number }) {
  return (
    <span className="ag-avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.58), background: seriesColor(vendor.series) }} aria-hidden>
      {vendor.mark}
    </span>
  )
}

export function FolderIcon() {
  return (
    <svg className="ag-icon" viewBox="0 0 16 16" aria-hidden>
      <path d="M2 4.5C2 3.7 2.7 3 3.5 3h3L8 4.5h4.5c.8 0 1.5.7 1.5 1.5v5.5c0 .8-.7 1.5-1.5 1.5h-9c-.8 0-1.5-.7-1.5-1.5z" />
    </svg>
  )
}

export function RepoIcon() {
  return (
    <svg className="ag-icon" viewBox="0 0 16 16" aria-hidden>
      <circle cx="4" cy="3.5" r="1.6" />
      <circle cx="4" cy="12.5" r="1.6" />
      <circle cx="12" cy="5.5" r="1.6" />
      <path d="M4 5.1v5.8M12 7.1c0 3-3 3.4-6.4 4.4" />
    </svg>
  )
}

/** The sidebar entry's glyph: two lanes, one forking off with an agent on it. */
export function SidebarIcon({ size }: { size: number; active: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden style={{ display: 'block' }}>
      <path d="M6 3.5v13" />
      <path d="M14 8.5v.5c0 3-8 2.5-8 6" />
      <circle cx="14" cy="5.5" r="2.4" />
      <circle cx="6" cy="16" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  )
}
