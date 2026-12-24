// Merges the data sources into one snapshot: one strip per session.
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { arrange, BAY_ORDER, demoBoardStrips, needsLine, surfaceOf } from '../shared/board.ts'
import { WINDOW_MS } from '../shared/defaults.ts'
import { demoMachine, demoUsage } from '../shared/demo.ts'
import type { AgentStrip, Bay, Hog, MachineReading, Segment, Snapshot, StateKind, TimelineEvent, TodoItem, UsageReading } from '../shared/types.ts'
import { memoryTight } from './alerts.ts'
import { type AgentListing, type JobTimelineEntry, listAgents, readInteractiveSession, readJobState, readJobTimeline } from './agents.ts'
import { type BriefJob, briefOf, jobNameOf, type RecentLine, requestBrief } from './brief.ts'
import { categoryOf, groupingPausedReason, requestCategory } from './categories.ts'
import { config } from './config.ts'
import { readHogs } from './hogs.ts'
import { currentLang, serverT } from './lang.ts'
import { type Job, jobsOf, pagesOf } from './jobs.ts'
import { pausedReason } from './model.ts'
import { cachedPr, projectOf } from './repo.ts'
import { readMachine } from './resources.ts'
import { readSessionTodos, type SessionTodos } from './sessionTodos.ts'
import { describeAction, digestTranscript, forgetTranscripts, readSubagents, type TranscriptDigest } from './transcript.ts'
import { readUsage } from './usage.ts'

// Two agent outputs closer together than this count as one continuous stretch of work
const ACTIVITY_GAP_MS = 2 * 60 * 1000
const TEXT_LIMIT = 280

// State comes only from official sources. Measured 2026-11-07: with AskUserQuestion pending in VSCode, status = waiting
// and waitingFor = input needed, so there is no need to infer it from the transcript
// (inference also misreports when a tool is interrupted and never gets a tool_result)
function stateKindOf(listing: AgentListing, jobState: string | null): StateKind {
  const state = listing.state ?? jobState
  if (state === 'failed') return 'failed'
  if (state === 'blocked' || listing.status === 'waiting') return 'needs'
  if (state === 'working' || listing.status === 'busy') return 'working'
  if (state === 'done') return 'done'
  return 'idle'
}

// Bay rules:
// - a failed background job that ended after the chat's last activity has no one handling it yet: counts as needs-you
// - chat stopped but a background job is still running: the work isn't finished, counts as in progress
// - Claude Code marks an interactive session idle after every turn. Activity within the timeline window counts as
//   just finished; only silence beyond the window counts as idle
function bayOf(kind: StateKind, updatedAt: number | null, now: number, jobs: Job[]): Bay {
  if (kind === 'failed' || kind === 'needs') return 'needs'
  if (jobs.some((job) => isUnhandledFailure(job, updatedAt))) return 'needs'
  if (kind === 'working' || jobs.some((job) => job.status === 'running')) return 'working'
  if (kind === 'done' || (updatedAt !== null && now - updatedAt <= WINDOW_MS)) return 'done'
  return 'idle'
}

/** Failed, and the chat hasn't moved since: nobody has picked it up */
function isUnhandledFailure(job: Job, updatedAt: number | null): boolean {
  return job.status === 'failed' && job.endedAt !== null && (updatedAt === null || job.endedAt > updatedAt)
}

/** Which background job the state rests on once the chat has stopped; null while the chat itself explains the state */
export function backgroundOf(strip: Pick<AgentStrip, 'bay' | 'stateKind' | 'updatedAt'>, jobs: Job[]): AgentStrip['background'] {
  if (strip.bay === 'needs' && strip.stateKind !== 'needs' && strip.stateKind !== 'failed') {
    const failed = jobs.find((job) => isUnhandledFailure(job, strip.updatedAt))
    if (failed !== undefined) return { name: jobNameOf(failed.description), status: 'failed', at: failed.endedAt ?? failed.startedAt }
  }
  if (strip.bay === 'working' && strip.stateKind !== 'working') {
    const running = jobs.find((job) => job.status === 'running')
    if (running !== undefined) return { name: jobNameOf(running.description), status: 'running', at: running.startedAt }
  }
  return null
}

function jobStateKind(state: string): StateKind {
  if (state === 'blocked') return 'needs'
  if (state === 'working' || state === 'failed' || state === 'done') return state
  return 'idle'
}

/** Flattens to one line of plain text: strips markdown markers and extra whitespace */
function oneLine(text: string | null | undefined): string {
  if (!text) return ''
  const flat = text.replace(/```[\s\S]*?```/g, ' ').replace(/[*`#>|]/g, '').replace(/\s+/g, ' ').trim()
  return flat.length > TEXT_LIMIT ? `${flat.slice(0, TEXT_LIMIT)}…` : flat
}

/**
 * State history of a background session: each timeline entry lasts until the next one. When the last entry disagrees
 * with the current state (the agents listing is authoritative), history stops at the last entry and the current state
 * is drawn after it.
 * Measured 2026-11-07: a restarted session's timeline still ended at yesterday's "blocked"; extending it as-is drew a
 * whole day of "waiting for you"
 */
function jobRuns(entries: JobTimelineEntry[], current: StateKind, startedAt: number | null, now: number): Segment[] {
  const runs: Segment[] = entries.map((entry, i) => ({ from: entry.at, to: entries[i + 1]?.at ?? now, state: jobStateKind(entry.state) }))
  const last = runs.at(-1)
  if (last === undefined) return [{ from: startedAt ?? now, to: now, state: current }]
  if (startedAt !== null && startedAt > last.from) {
    last.to = startedAt
    runs.push({ from: startedAt, to: now, state: current })
  } else if (last.state !== current) {
    last.to = last.from
    runs.push({ from: last.from, to: now, state: current })
  }
  return runs
}

/** Interactive sessions have no state history: agent outputs no more than ACTIVITY_GAP_MS apart merge into one "working" stretch, then the current state is appended */
function activityRuns(digest: TranscriptDigest, current: StateKind, currentSince: number | null, now: number): Segment[] {
  const runs: Segment[] = []
  for (const t of [...digest.activityTimes].sort((a, b) => a - b)) {
    const last = runs.at(-1)
    if (last !== undefined && t - last.to <= ACTIVITY_GAP_MS) {
      last.to = t
    } else {
      runs.push({ from: t, to: t + 20_000, state: 'working' })
    }
  }
  const last = runs.at(-1)
  if (current === 'working' && last !== undefined && now - last.to <= ACTIVITY_GAP_MS) {
    last.to = now
  } else if (current === 'working' || current === 'needs') {
    runs.push({ from: currentSince ?? last?.to ?? now, to: now, state: current })
  }
  return runs
}

/** Since when the current state has held: walk back from the end over stretches with the same state that meet end to
 *  end. A gap between two stretches means another state in between, so the run counts from after the gap (walking all
 *  the way back used to measure "running for" from the earliest activity read) */
export function stateSinceOf(runs: Segment[], current: StateKind): number | null {
  let since: number | null = null
  for (let i = runs.length - 1; i >= 0 && runs[i].state === current; i--) {
    since = runs[i].from
    if (i > 0 && runs[i - 1].to < runs[i].from) break
  }
  return since
}

/** When an interactive session's current turn began. observedAt: when it was last seen */
export interface TurnMark {
  inTurn: boolean
  since: number
  observedAt: number
}
// Seen again after a longer gap than this (the board was closed), a new turn may have started in between and the start
// noted before can't be used
const TURN_OBSERVE_GAP_MS = 15_000

/**
 * The start of the current turn: the moment status went from idle to busy / waiting. statusUpdatedAt is the moment of
 * the last change, and a permission prompt goes busy → waiting → busy, so it moves to the moment you approved (measured
 * 2026-11-11: a turn a minute long read as 30 seconds). So the changes seen while the board is open are noted, and
 * waiting ↔ busy is not a new turn. Not seen before, or seen with a gap: statusUpdatedAt is all there is
 */
export function nextTurn(prev: TurnMark | undefined, status: string | undefined, statusUpdatedAt: number | null, now: number): TurnMark | undefined {
  if (statusUpdatedAt === null) return undefined
  const inTurn = status === 'busy' || status === 'waiting'
  const continuous = prev !== undefined && now - prev.observedAt <= TURN_OBSERVE_GAP_MS
  if (inTurn && continuous && prev.inTurn) return { inTurn, since: prev.since, observedAt: now }
  return { inTurn, since: statusUpdatedAt, observedAt: now }
}

// sessionId → the start of its current turn; updated only while collecting, dropped for sessions no longer listed
const turns = new Map<string, TurnMark>()

/** Segments drawn on the band: idle is skipped; "done" is a moment, drawn as a thin tick; clipped to the window */
function bandSegments(runs: Segment[], start: number): Segment[] {
  const shown: Segment[] = []
  for (const run of runs) {
    const to = run.state === 'done' ? run.from : run.to
    if (run.state === 'idle' || to < start) continue
    shown.push({ from: Math.max(run.from, start), to, state: run.state })
  }
  return shown
}

function nowLine(kind: StateKind, listing: AgentListing, jobDetail: string | null, jobNeeds: string | null, digest: TranscriptDigest | null): string {
  if (kind === 'needs') return needsLine(listing.waitingFor, oneLine(jobNeeds ?? digest?.lastAgentText ?? jobDetail), serverT)
  if (kind === 'working') {
    const lastAction = digest?.lastAction ? describeAction(digest.lastAction, serverT) : null
    return oneLine(jobDetail ?? lastAction ?? digest?.lastAgentText) || serverT('now.working')
  }
  return oneLine(jobDetail ?? digest?.lastAgentText ?? digest?.lastPrompt) || serverT('now.none')
}

const SHOWN_WORKTREES = 4
// Each transcript entry handed to Haiku for the progress note is cut to this length:
// enough to see what's going on, without sending long replies whole
const RECENT_LIMIT = 500

function clip(text: string, limit: number): string {
  const flat = oneLine(text)
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

/** Background sessions open with the dispatch instructions; interactive sessions with the first few things you said */
function openingOf(intent: string | null, digest: TranscriptDigest | null): string[] {
  const prompts = digest?.openingPrompts ?? []
  return intent === null ? prompts : [intent, ...prompts.filter((p) => p !== intent)].slice(0, 3)
}

// Paths mentioned in commands can be plain files (measured 2026-11-07: a stray .log file was taken for a worktree):
// for existing paths check that it is a directory, for deleted ones go by the extension
const FILE_SUFFIX = /\.(log|txt|json|jsonl|md|out|err|png|jpe?g|csv|html|sh|py|ts)$/i
function looksLikeFile(path: string): boolean {
  try {
    return !statSync(path).isDirectory()
  } catch {
    return FILE_SUFFIX.test(path)
  }
}

type PlanFields = 'goal' | 'todos' | 'todoSource' | 'todosDoneEarlier' | 'progress' | 'progressAt' | 'worktrees'

/** The strip's todos, latest progress and attached worktrees. A todo list the session wrote itself wins; Haiku's extraction is used only when there is none */
function planOf(opening: string[], digest: TranscriptDigest | null, sessionId: string, manual: SessionTodos | null): Pick<AgentStrip, PlanFields> {
  const brief = briefOf(sessionId)
  const todos = manual?.items ?? brief.todos
  const worktrees = Object.entries(digest?.worktrees ?? {})
    .filter(([path]) => !looksLikeFile(path))
    .sort(([, a], [, b]) => b - a)
    .slice(0, SHOWN_WORKTREES)
    .map(([path, lastAt]) => ({ path, name: basename(path), lastAt, exists: existsSync(path) }))
  return {
    goal: opening.length === 0 ? null : clip(opening[0], TEXT_LIMIT),
    todos,
    todoSource: todos === null ? null : manual !== null ? 'session' : 'haiku',
    todosDoneEarlier: manual === null ? 0 : manual.doneEarlier,
    progress: brief.progress,
    progressAt: brief.progressAt,
    worktrees,
  }
}

/** Raw material for brief.ts; nothing is actually called when the content hasn't changed */
function briefJobOf(strip: AgentStrip, opening: string[], manual: TodoItem[] | null): BriefJob {
  // events are newest first; Haiku reads in chronological order
  const recent: RecentLine[] = [...strip.events].reverse()
    .filter((event) => event.text)
    .map((event) => ({ role: event.actor, text: clip(event.text, RECENT_LIMIT) }))
  if (recent.length > 0) recent.push({ role: 'now', text: strip.now })
  return {
    sessionId: strip.sessionId,
    opening,
    manual,
    recent,
    activityKey: `${strip.updatedAt ?? 0}:${strip.stateKind}`,
    settled: strip.stateKind !== 'working',
    priority: BAY_ORDER.indexOf(strip.bay),
  }
}

interface Built {
  strip: AgentStrip
  opening: string[]
  manual: SessionTodos | null
}

async function buildStrip(listing: AgentListing, now: number): Promise<Built> {
  const start = now - WINDOW_MS
  const background = listing.kind === 'background'
  const [job, timeline, session, digest, manual] = await Promise.all([
    background ? readJobState(listing.sessionId) : null,
    background ? readJobTimeline(listing.sessionId) : [],
    background ? null : readInteractiveSession(listing.pid),
    digestTranscript(listing.sessionId),
    readSessionTodos(OWN_CWD, listing.sessionId),
  ])
  const kind = stateKindOf(listing, job?.state ?? null)
  const nameSource = job?.nameSource ?? session?.nameSource ?? null
  // The newest custom-title in the transcript wins (renaming from the dashboard writes it there; the process's
  // in-memory listing.name doesn't follow), then the name you gave it. Auto names (username plus a hex suffix)
  // are replaced by the title VSCode's sidebar shows
  const name = digest?.customTitle ?? (nameSource === 'user' ? listing.name : digest?.aiTitle ?? listing.name)

  const events: TimelineEvent[] = background
    ? timeline.slice(-10).map((e) => ({ at: e.at, actor: 'agent', state: jobStateKind(e.state), text: oneLine(e.detail) }))
    : (digest?.recentTurns ?? []).map((t) => ({ at: t.at, actor: t.actor, state: null, text: oneLine(t.text) }))

  const startedAt = listing.startedAt === undefined ? null : Number(listing.startedAt)
  // Start of an interactive session's current state: when status really is waiting/busy use the moment it changed;
  // with AskUserQuestion pending, status is still busy, so use the moment of the agent's last output
  const currentSince = kind === 'needs' && listing.status !== 'waiting'
    ? digest?.activityTimes.at(-1) ?? null
    : session?.statusUpdatedAt ?? null
  const turn = background ? undefined : nextTurn(turns.get(listing.sessionId), listing.status, session?.statusUpdatedAt ?? null, now)
  if (turn !== undefined) turns.set(listing.sessionId, turn)
  const runs = background
    ? jobRuns(timeline, kind, startedAt, now)
    : digest === null ? [] : activityRuns(digest, kind, currentSince, now)

  const lastSeen = Math.max(timeline.at(-1)?.at ?? 0, digest?.activityTimes.at(-1) ?? 0, session?.statusUpdatedAt ?? 0)
  const subagents = digest === null ? [] : await readSubagents(digest.path, start)
  const [jobs, pages] = digest === null ? [[], []] : await Promise.all([jobsOf(digest.jobs), pagesOf(digest.pages, OWN_PORT, now)])
  const branch = digest?.branch ?? null
  const opening = openingOf(job?.intent ?? null, digest)
  const updatedAt = lastSeen || null
  const bay = bayOf(kind, updatedAt, now, jobs)

  const strip: AgentStrip = {
    sessionId: listing.sessionId,
    shortId: listing.id,
    kind: listing.kind,
    surface: surfaceOf(background ? null : session?.entrypoint ?? '', serverT),
    name,
    project: await projectOf(listing.cwd),
    cwd: listing.cwd,
    branch,
    bay,
    stateKind: kind,
    now: nowLine(kind, listing, job?.detail ?? null, job?.needs ?? null, digest),
    lastPrompt: oneLine(digest?.lastPrompt) || null,
    ...planOf(opening, digest, listing.sessionId, manual),
    // An interactive session has official starting points, more exact than walking back over activity (a command that
    // runs for minutes without output splits the activity): working = when this turn began; needs = when the waiting began
    // (with a question pending, the agent's last output)
    stateSince: background ? stateSinceOf(runs, kind)
      : (kind === 'working' ? turn?.since : currentSince) ?? stateSinceOf(runs, kind),
    updatedAt,
    startedAt,
    segments: bandSegments(runs, start),
    events: events.reverse(),
    subagents,
    background: backgroundOf({ bay, stateKind: kind, updatedAt }, jobs),
    pages,
    pr: cachedPr(listing.cwd, branch),
    category: categoryOf(listing.sessionId),
    contextTokens: digest?.contextTokens ?? null,
    memoryBytes: null,
  }
  return { strip, opening, manual }
}

function bareStrip(listing: AgentListing): AgentStrip {
  const kind = stateKindOf(listing, null)
  return {
    sessionId: listing.sessionId, shortId: listing.id, kind: listing.kind,
    surface: serverT(listing.kind === 'background' ? 'surface.background' : 'surface.interactive'), name: listing.name,
    project: listing.cwd, cwd: listing.cwd, branch: null, bay: bayOf(kind, null, 0, []), stateKind: kind,
    now: serverT('now.unreadable'), lastPrompt: null, goal: null, todos: null, todoSource: null, todosDoneEarlier: 0, progress: null, progressAt: null, worktrees: [], stateSince: null, updatedAt: null,
    startedAt: listing.startedAt === undefined ? null : Number(listing.startedAt),
    segments: [], events: [], subagents: [], background: null, pages: [], pr: null, category: categoryOf(listing.sessionId), contextTokens: null, memoryBytes: null,
  }
}

let lastCliFailure: string | null = null

/** "Command failed" says nothing; the real reason is in claude's stderr. The same error is logged once, so it doesn't print a line every 3 seconds */
function describeCliFailure(err: Error & { stderr?: string }): string {
  const reason = err.stderr?.split('\n').map((line) => line.trim()).find(Boolean) ?? err.message.split('\n')[0]
  if (reason !== lastCliFailure) {
    console.warn(`[agents] ${err.message.split('\n')[0]}\n${err.stderr ?? ''}`)
    lastCliFailure = reason
  }
  return reason
}

export interface Collected {
  snapshot: Snapshot
  /** Includes retired (collapsed) strips; write actions look a strip up by sessionId */
  allStrips: AgentStrip[]
  /** Retired strips that became running or waiting again: the caller restores them to the board */
  revived: string[]
}

// The dashboard's own page doesn't count as a page a session opened
const OWN_PORT = config.port

// The dashboard's own `claude -p /usage` runs in the state dir; for those few seconds it also registers as a session
// and must not show up as a strip
const OWN_CWD = config.stateDir

/** Hides retired strips, requests groups and briefs for the ones on display and wraps everything into a Snapshot */
function assemble(allStrips: AgentStrip[], built: ReadonlyMap<string, Built>, retired: ReadonlyMap<string, number>, now: number,
  usage: UsageReading | null, machine: MachineReading | null, hogs: Hog[] | null): Collected {
  const { shown, retiredRows, revived } = arrange(allStrips, retired)
  // Only strips on display get sorted into a group and have todos and progress written; retired ones cost nothing
  for (const strip of shown) {
    const source = built.get(strip.sessionId)
    if (source === undefined) continue
    requestCategory({ sessionId: strip.sessionId, title: strip.name, cwd: strip.cwd, opening: source.opening })
    requestBrief(briefJobOf(strip, source.opening, source.manual?.items ?? null))
  }
  const snapshot: Snapshot = { takenAt: now, lang: currentLang(), windowMs: WINDOW_MS, strips: shown, retired: retiredRows, usage, machine, hogs, briefsHeld: memoryTight(), briefsPaused: pausedReason('haiku'), groupingPaused: groupingPausedReason(), error: null, briefsEnabled: config.briefsEnabled, contextLine: config.contextLine }
  return { snapshot, allStrips, revived }
}

/** Demo mode: the fixture strips from shared/demo.ts go through the same ordering and retire logic as real ones */
function collectDemo(retired: ReadonlyMap<string, number>): Collected {
  const now = Date.now()
  const strips = demoBoardStrips(now, serverT)
  // Briefs are not requested: nothing is built from files, so there is nothing for Haiku to read
  return assemble(strips, new Map(), retired, now, demoUsage(now), demoMachine(now), readHogs(null, now)?.hogs ?? null)
}

export async function collectSnapshot(retired: ReadonlyMap<string, number>): Promise<Collected> {
  if (config.demo) return collectDemo(retired)
  const now = Date.now()
  const usage = await readUsage()
  let listings: AgentListing[]
  try {
    listings = (await listAgents()).filter((listing) => listing.cwd !== OWN_CWD)
  } catch (err) {
    // Boundary downgrade: claude not on PATH / the CLI changed its output format. The UI shows the reason; retried next round
    const error = describeCliFailure(err as Error & { stderr?: string })
    const snapshot: Snapshot = { takenAt: now, lang: currentLang(), windowMs: WINDOW_MS, strips: [], retired: [], usage, machine: await readMachine(), hogs: readHogs(null, now)?.hogs ?? null, briefsHeld: memoryTight(), briefsPaused: pausedReason('haiku'), groupingPaused: groupingPausedReason(), error, briefsEnabled: config.briefsEnabled, contextLine: config.contextLine }
    return { snapshot, allStrips: [], revived: [] }
  }
  const settled = await Promise.allSettled(listings.map((l) => buildStrip(l, now)))
  const listed = new Set(listings.map((listing) => listing.sessionId))
  forgetTranscripts(listed)
  for (const sessionId of turns.keys()) if (!listed.has(sessionId)) turns.delete(sessionId)
  const built = new Map<string, Built>()
  const allStrips = settled.map((outcome, i) => {
    if (outcome.status === 'fulfilled') {
      built.set(outcome.value.strip.sessionId, outcome.value)
      return outcome.value.strip
    }
    // Per-strip downgrade: a session may end and its files vanish mid-read. Show only what the agents listing has; don't sink the whole snapshot
    console.warn(`[collect] ${listings[i].name}: ${(outcome.reason as Error).message}`)
    return bareStrip(listings[i])
  })
  // The ranking also gives each session's own memory (its process and everything it started) for its card
  const hogReading = readHogs(new Map(allStrips.map((strip) => [strip.sessionId, strip.name])), now)
  for (const strip of allStrips) strip.memoryBytes = hogReading?.sessionMemory.get(strip.sessionId) ?? null
  return assemble(allStrips, built, retired, now, usage, await readMachine(), hogReading?.hogs ?? null)
}
