/** The outcome of a git quick action, with the commands that actually ran (DESIGN.md: show both). */
import { useEffect, useRef } from 'react'
import type { Translate } from './dsh.ts'

export interface ToastState {
  id: number
  tone: 'done' | 'failed'
  title: string
  commands: string[]
  /** git's own message, for a failure. */
  output?: string
}

export function Toast({ toast, t, onClose }: { toast: ToastState; t: Translate; onClose: () => void }) {
  // Successes fade on their own; failures stay until read. The page re-renders every few seconds,
  // so the timer must not restart with each new onClose.
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (toast.tone !== 'done') return undefined
    const timer = setTimeout(() => close.current(), 6_000)
    return () => clearTimeout(timer)
  }, [toast.id, toast.tone])
  return (
    <div className={`ag-toast is-${toast.tone}`} role={toast.tone === 'failed' ? 'alert' : 'status'}>
      <div className="ag-toast-head">
        <span className="ag-toast-title">{toast.title}</span>
        <button type="button" className="ag-icon-btn" aria-label={t('pane.close')} title={t('pane.close')} onClick={onClose}>
          <svg viewBox="0 0 16 16" aria-hidden><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" /></svg>
        </button>
      </div>
      {toast.commands.length > 0 && <pre className="ag-toast-commands">{toast.commands.join('\n')}</pre>}
      {toast.output !== undefined && toast.output !== '' && <pre className="ag-toast-output">{toast.output}</pre>}
    </div>
  )
}
