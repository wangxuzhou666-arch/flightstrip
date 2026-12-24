// The past 3 hours: when this session was active.
// User feedback 2026-11-07: a lone thin bar with the phrase "past 3 hours" beside it was misread as a progress bar.
// So it is collapsed by default with the conclusion in the title; once expanded the axis shows clock times, and the
// meaning of each color is written beside it
import type { MessageKey } from '../../shared/i18n/index.ts'
import type { AgentStrip, Segment } from '../../shared/types.ts'
import { type I18n, useI18n } from './i18n.tsx'

const HOUR = 3_600_000

function position(at: number, start: number, windowMs: number): number {
  return Math.min(100, Math.max(0, ((at - start) / windowMs) * 100))
}

function Bar({ from, to, start, windowMs, className, title }: {
  from: number; to: number; start: number; windowMs: number; className: string; title: string
}) {
  const left = position(from, start, windowMs)
  const width = Math.max(0.6, position(to, start, windowMs) - left)
  return <span className={className} style={{ left: `${left}%`, width: `${width}%` }} title={title} />
}

const SEGMENT_KEYS = {
  working: 'timeline.working', needs: 'timeline.needs', failed: 'timeline.failed', done: 'timeline.done',
} as const satisfies Partial<Record<Segment['state'], MessageKey>>
/** The one-line headline shown while collapsed */
function headline(strip: AgentStrip, now: number, { t, fmt }: Pick<I18n, 't' | 'fmt'>): string {
  const turns = strip.segments.filter((s) => s.state === 'working').length
  const activity = turns === 0 ? t('timeline.quiet') : `${t('timeline.active', { n: turns })}${t('sep.comma')}${fmt.joinAgo(t('timeline.last'), strip.updatedAt, now)}`
  return t('timeline.headline', { activity })
}

export function Timeline({ strip, now, windowMs }: { strip: AgentStrip; now: number; windowMs: number }) {
  const i18n = useI18n()
  const { t, fmt } = i18n
  const start = now - windowMs
  if (strip.segments.length === 0) return null
  // The axis marks whole hours, with "now" at the far right
  const ticks: number[] = []
  for (let t = Math.ceil(start / HOUR) * HOUR; t < now - HOUR / 6; t += HOUR) ticks.push(t)
  return (
    <details className="timeline">
      <summary>{headline(strip, now, i18n)}</summary>
      <div className="timeline-body">
        <div className="timeline-axis" aria-hidden="true">
          {ticks.map((tick) => <span key={tick} style={{ left: `${position(tick, start, windowMs)}%` }}>{fmt.clock(tick)}</span>)}
          <span className="timeline-now">{t('timeline.now')}</span>
        </div>
        <span className="timeline-track">
          {strip.segments.map((s) => (
            <Bar key={`${s.from}-${s.state}`} from={s.from} to={s.to} start={start} windowMs={windowMs} className={`timeline-bar timeline-bar--${s.state}`}
              title={`${fmt.clock(s.from)}–${fmt.clock(s.to)} ${s.state === 'idle' ? '' : t(SEGMENT_KEYS[s.state])}`} />
          ))}
        </span>
        <p className="timeline-legend">
          <span><i className="swatch timeline-bar--working" />{t('timeline.working')}</span>
          {strip.segments.some((s) => s.state === 'needs') && <span><i className="swatch timeline-bar--needs" />{t('timeline.needs')}</span>}
          <span>{t('timeline.blank')}</span>
        </p>
      </div>
    </details>
  )
}
