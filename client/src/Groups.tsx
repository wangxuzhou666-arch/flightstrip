// The overview: five fixed groups from top to bottom, each session sorted into one by Sonnet (server/categories.ts).
// Groups with no session are hidden, and sessions not sorted yet wait at the very top. A group is as wide as its tiles
// need, so several small ones share a row instead of leaving one tile alone on each.
// Tiles are equal height, in the order the server set (waiting → running → just finished → idle). How many sessions need
// you is in the readings band at the top of the page, which opens the first one. Retired strips fold at the very bottom
import { useEffect, useState } from 'react'
import { CATEGORIES, type Category } from '../../shared/categories.ts'
import type { MessageKey } from '../../shared/i18n/index.ts'
import type { AgentStrip, Bay, Snapshot } from '../../shared/types.ts'
import { useI18n } from './i18n.tsx'
import { CaretIcon } from './icons.tsx'
import { RetiredFold } from './Retired.tsx'
import { SessionTile } from './SessionCard.tsx'

/** Stands in for the category of sessions not sorted yet */
const PENDING = 'pending'
const COLLAPSED_KEY = 'flightstrip.collapsedGroups'
// However wide the screen, a row holds at most 4 tiles; see .groups in styles.css
const MAX_SPAN = 4

const GROUP_KEYS = {
  work: 'group.work', startup: 'group.startup', learning: 'group.learning', life: 'group.life', tools: 'group.tools',
} as const satisfies Record<Category, MessageKey>

function readCollapsed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY)
    return new Set(raw === null ? [] : (JSON.parse(raw) as string[]))
  } catch {
    return new Set()
  }
}

/** Which groups are collapsed: just this browser's preference kept in localStorage; if it can't be stored, everything is expanded on every load */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const save = (next: Set<string>) => {
    setCollapsed(next)
    try {
      window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
    } catch {
      // Private mode etc. can't store it: this time it still takes effect, the next load is fully expanded again
    }
  }
  const toggle = (key: string) => {
    const next = new Set(collapsed)
    if (!next.delete(key)) next.add(key)
    save(next)
  }
  const expand = (key: string) => {
    if (!collapsed.has(key)) return
    const next = new Set(collapsed)
    next.delete(key)
    save(next)
  }
  return { collapsed, toggle, expand }
}

/** A collapsed group's one line: whether something inside needs attention */
const SUMMARY = [
  { bay: 'needs', tone: 'warn', key: 'group.summary.needs' },
  { bay: 'working', tone: 'ongoing', key: 'group.summary.working' },
  { bay: 'done', tone: 'ok', key: 'group.summary.done' },
  { bay: 'idle', tone: 'idle', key: 'group.summary.idle' },
] as const satisfies { bay: Bay; tone: string; key: MessageKey }[]

function GroupSection({ id, name, hint, strips, snapshot, collapsed, onToggle, openId, onOpen }: {
  id: string; name: string; hint?: string; strips: AgentStrip[]; snapshot: Snapshot; collapsed: boolean; onToggle: () => void
  openId: string | null; onOpen: (strip: AgentStrip) => void
}) {
  const { t } = useI18n()
  const summary = SUMMARY.map((item) => ({ ...item, n: strips.filter((s) => s.bay === item.bay).length })).filter((item) => item.n > 0)
  return (
    <section className="group" aria-label={name} data-group={id} data-span={Math.min(strips.length, MAX_SPAN)} data-collapsed={collapsed || undefined}>
      <div className="group-head">
        <button type="button" className="group-toggle" aria-expanded={!collapsed} aria-controls={`group-${id}`} onClick={onToggle}>
          <CaretIcon />
          <span className="group-name">{name}</span>
          <span className="count">{strips.length}</span>
          {collapsed && (
            <span className="group-sum">
              {summary.map((item) => <span key={item.bay} data-tone={item.tone}>{t(item.key, { n: item.n })}</span>)}
            </span>
          )}
        </button>
        {hint !== undefined && !collapsed && <p className="group-hint">{hint}</p>}
      </div>
      <div id={`group-${id}`} className="group-body" hidden={collapsed}>
        {!collapsed && (
          <ol className="tiles">
            {strips.map((strip) => (
              <SessionTile key={strip.sessionId} strip={strip} now={snapshot.takenAt}
                briefsEnabled={snapshot.briefsEnabled} contextLine={snapshot.contextLine}
                open={openId === strip.sessionId} onOpen={() => onOpen(strip)} />
            ))}
          </ol>
        )}
      </div>
    </section>
  )
}

/** Opening a session: expand its group if it is collapsed, then scroll its tile into view */
export function useReveal() {
  const { collapsed, toggle, expand } = useCollapsed()
  const [revealing, setRevealing] = useState<string | null>(null)
  useEffect(() => {
    // Wait for the group to expand and the tile to render before scrolling
    if (revealing === null) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    document.getElementById(`card-${revealing}`)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' })
    setRevealing(null)
  }, [revealing])
  const reveal = (strip: AgentStrip) => {
    expand(strip.category ?? PENDING)
    setRevealing(strip.sessionId)
  }
  return { collapsed, toggle, reveal }
}

export function GroupedOverview({ snapshot, collapsed, toggle, openId, onOpen }: {
  snapshot: Snapshot; collapsed: Set<string>; toggle: (key: string) => void; openId: string | null; onOpen: (strip: AgentStrip) => void
}) {
  const { t } = useI18n()
  const { strips, briefsEnabled, groupingPaused } = snapshot
  // With briefs off nothing gets sorted, so the one group is simply every session
  const pendingName = briefsEnabled ? t('group.pending') : t('group.all')
  const pendingHint = !briefsEnabled ? undefined : groupingPaused === null ? t('group.pendingHint') : t('group.pausedHint', { reason: groupingPaused })
  const order: (Category | null)[] = [null, ...CATEGORIES]
  const groups = order.map((category) => ({ category, members: strips.filter((s) => s.category === category) })).filter(({ members }) => members.length > 0)

  return (
    <>
      {strips.length === 0 && snapshot.error === null && <p className="hint">{t('overview.empty')}</p>}
      <div className="groups">
        {groups.map(({ category, members }) => {
          const id = category ?? PENDING
          return (
            <GroupSection key={id} id={id} name={category === null ? pendingName : t(GROUP_KEYS[category])} hint={category === null ? pendingHint : undefined}
              strips={members} snapshot={snapshot} collapsed={collapsed.has(id)} onToggle={() => toggle(id)} openId={openId} onOpen={onOpen} />
          )
        })}
      </div>
      {snapshot.retired.length > 0 && <RetiredFold rows={snapshot.retired} now={snapshot.takenAt} />}
    </>
  )
}
