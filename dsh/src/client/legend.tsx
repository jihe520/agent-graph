/**
 * The legend (DESIGN.md "可以"): every mark, line and color the graph uses, drawn by the same
 * components that draw the graph, so the two cannot disagree.
 */
import type { ReactNode } from 'react'
import type { Translate } from './dsh.ts'
import { AgentBead, CommitDot, seriesColor, SubagentDot, WorktreeMark } from './marks.tsx'
import type { AgentState, AgentView } from './model.ts'
import type { Vendor } from './vendor.ts'

const SAMPLE_VENDOR: Vendor = { id: 'deepseek', name: 'DeepSeek', mark: 'D', series: 1 }

function sample(state: AgentState): AgentView {
  return {
    id: state, title: '', state, failed: false, vendor: SAMPLE_VENDOR, model: null, role: null, since: null, step: null,
    lastEnd: null, pending: null, updatedAt: 0, known: true, subagents: [],
  }
}

function Mark({ children, width = 28 }: { children: ReactNode; width?: number }) {
  return <svg className="ag-legend-mark" width={width} height={24} viewBox={`0 0 ${String(width)} 24`} aria-hidden>{children}</svg>
}

function Line({ dash }: { dash?: string }) {
  return (
    <Mark>
      <path d="M4 12H24" stroke="var(--ag-trunk)" strokeWidth={1.5} strokeLinecap="round" fill="none" {...(dash === undefined ? {} : { strokeDasharray: dash })} />
    </Mark>
  )
}

export function Legend({ t, vendors, color, trunk, onClose }: { t: Translate; vendors: readonly Vendor[]; color: 'agent' | 'branch'; trunk: string; onClose: () => void }) {
  const states: AgentState[] = ['waiting', 'done', 'running', 'idle']
  return (
    <aside className="ag-legend" aria-label={t('legend.title')}>
      <div className="ag-legend-head">
        <span>{t('legend.title')}</span>
        <button type="button" className="ag-icon-btn" aria-label={t('pane.close')} title={t('pane.close')} onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" /></svg>
        </button>
      </div>
      <ul>
        <li><Mark><WorktreeMark x={14} y={12} color="var(--ag-trunk)" /></Mark>{t('legend.worktree')}</li>
        {states.map(state => (
          <li key={state}><Mark><AgentBead x={14} y={12} agent={sample(state)} lead={false} dim={false} /></Mark>{t(`state.${state}`)}</li>
        ))}
        <li>
          <Mark width={40}>
            <SubagentDot x={12} y={12} agent={sample('running')} dim={false} />
            <SubagentDot x={28} y={12} agent={sample('done')} dim={false} />
          </Mark>
          {t('legend.subagent')}
        </li>
        <li><Mark><CommitDot x={14} y={12} color="var(--ag-human)" merge={false} dim={false} /></Mark>{t('legend.commit')}</li>
        <li><Mark><CommitDot x={14} y={12} color="var(--ag-human)" merge dim={false} /></Mark>{t('legend.merge')}</li>
        <li><Line />{t('legend.lane')}</li>
        <li><Line dash="2 5" />{t('legend.dashed')}</li>
        <li><Line dash="1 4" />{t('legend.dotted')}</li>
      </ul>
      <div className="ag-legend-colors">
        {color === 'agent'
          ? (
            <>
              {vendors.map(vendor => (
                <span key={vendor.id} className="ag-legend-swatch"><i style={{ background: seriesColor(vendor.series) }} />{vendor.name}</span>
              ))}
              <span className="ag-legend-swatch"><i style={{ background: 'var(--ag-trunk)' }} />{trunk}</span>
              <span className="ag-legend-swatch"><i style={{ background: 'var(--ag-quiet)' }} />{t('legend.quiet')}</span>
              <span className="ag-legend-swatch"><i style={{ background: 'var(--ag-human)' }} />{t('legend.you')}</span>
            </>
          )
          : <span className="ag-muted">{t('legend.byBranch')}</span>}
      </div>
    </aside>
  )
}
