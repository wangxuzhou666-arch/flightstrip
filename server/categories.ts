// Sorts each new session into one of five fixed groups: its title, folder and opening messages go to Sonnet, which picks
// one. Not asked again while the opening (at most 3 messages) stays the same, so a session costs 1 to 3 calls while you
// type those and never changes group afterwards. A scheduled task opens with the same template every time, only dates and
// numbers differ: it takes the group it already has without a call.
// Results are stored in categories.json in the state dir, so a restart doesn't recompute. Only requested while the
// dashboard is open (collect is driven by refresh). With FLIGHTSTRIP_BRIEFS=off none of this runs and there are no groups.
// The group is stored as an id, so switching the page's language costs nothing
import { createHash } from 'node:crypto'
import { CATEGORIES, type Category } from '../shared/categories.ts'
import { memoryTight } from './alerts.ts'
import { config } from './config.ts'
import { serverT } from './lang.ts'
import { ask, canCall, pausedReason, retryDelay } from './model.ts'
import { readState, writeState } from './state.ts'

const CATEGORY_PROMPT = [
  'You sort one person\'s AI conversations into groups. Below are the title of a conversation, the folder it runs in and the first things the person said, in any language. Decide what the task is for and pick one of five groups.',
  '',
  'work: their job, and getting one. Tasks for an employer or a client who hired them, work code and reviews, colleagues, resumes, interviews, job applications.',
  'startup: their own business. Building or running a product for customers of their own, market research, pricing, launches, business ideas.',
  'learning: studying. Courses, homework, exams, papers, practice problems, understanding a concept.',
  'life: everyday and private things. Cooking, travel, shopping, subscriptions and refunds, bills, health, family and friends.',
  'tools: things they build or fix for their own use. Scripts, dotfiles, dashboards, automation, setting up or cleaning up a computer or an AI assistant.',
  '',
  'Go by what the task is for, not by the technology: code for an employer is work, code for their own customers is startup, code for their own convenience is tools. When code gives no sign of whom it is for, pick work.',
  'If the title and the opening disagree, go by the opening. When unsure, pick the closest group.',
  'Output only the group\'s name, exactly as written above, and nothing else.',
].join('\n')

// Bump this number when the prompt or the groups change: sessions still on the board get sorted again
const PROMPT_VERSION = 1
const OPENING_LIMIT = 800
// A session not on the board for this long loses its group
const FORGET_MS = 30 * 24 * 3_600_000
const FILE = 'categories.json'

interface Entry {
  category: Category | null
  /** Which opening it was sorted by */
  key: string | null
  /** The template of the opening, see templateOf */
  template: string | null
  failedAt: number | null
  /** Failures in a row, cleared on success; decides how long until the next try */
  failures: number
  seenAt: number
}

export interface CategoryJob {
  sessionId: string
  title: string
  cwd: string
  opening: string[]
}

let entries: Record<string, Entry> = {}
let started = false
let onUpdate: () => void = () => {}
const pending = new Map<string, CategoryJob>()
let working = false
/** Why the latest try failed; null once one succeeds */
let lastFailure: string | null = null

export async function startCategories(onDone: () => void): Promise<void> {
  if (!config.briefsEnabled) return
  entries = ((await readState(FILE)) ?? {}) as Record<string, Entry>
  onUpdate = onDone
  started = true
}

/** The group of this session; null until it is sorted */
export function categoryOf(sessionId: string): Category | null {
  return entries[sessionId]?.category ?? null
}

/** Why sessions aren't being sorted right now; null while it runs as usual */
export function groupingPausedReason(): string | null {
  const stopped = pausedReason('sonnet') ?? (memoryTight() ? serverT('model.paused.memory') : null)
  return stopped ?? (lastFailure === null ? null : serverT('model.paused.failed', { reason: lastFailure }))
}

function categoryInput(job: CategoryJob): string {
  const said = job.opening.map((text, i) => `Message ${i + 1}: ${text.slice(0, OPENING_LIMIT)}`).join('\n\n')
  return `Title: ${job.title}\nFolder: ${job.cwd}\n\nWhat they said first:\n${said}`
}

/** The one group the reply names; none, or several at once, counts as not sorted */
export function parseCategory(reply: string): Category | null {
  const words: string[] = reply.toLowerCase().match(/[a-z]+/g) ?? []
  const named = CATEGORIES.filter((category) => words.includes(category))
  return named.length === 1 ? named[0] : null
}

function keyOf(opening: string[]): string {
  return createHash('sha1').update(`v${PROMPT_VERSION}\n${opening.join('\n\u0000')}`).digest('hex').slice(0, 16)
}

// An opening shorter than this ("carry on from yesterday") says nothing about being the same task, so it has no template
const TEMPLATE_MIN = 24

/** The opening without its digits, plus the folder. The same one = the same scheduled task, or a conversation forked off
 *  the same start. All of it counts, not just its first line: two different tasks can open with the same heading */
function templateOf({ cwd, opening }: CategoryJob): string | null {
  const texts = opening.map((text) => text.replace(/[\d\s]+/g, ''))
  return texts[0].length < TEMPLATE_MIN ? null : keyOf([cwd, ...texts])
}

function knownCategory(job: CategoryJob): Category | null {
  const template = templateOf(job)
  return template === null ? null : Object.values(entries).find((entry) => entry.template === template && entry.category !== null)?.category ?? null
}

/** Whether to sort (again): it has an opening, the opening changed, and the last failure is long enough ago */
function isDue(job: CategoryJob): boolean {
  const entry = entries[job.sessionId]
  if (job.opening.length === 0 || entry?.key === keyOf(job.opening)) return false
  return entry?.failedAt == null || Date.now() - entry.failedAt >= retryDelay(entry.failures)
}

/** collect calls this every round for the strips on display; an unchanged opening is skipped and costs nothing */
export function requestCategory(job: CategoryJob): void {
  const entry = entries[job.sessionId]
  if (entry !== undefined) entry.seenAt = Date.now()
  if (!started || !isDue(job)) return
  pending.set(job.sessionId, job)
  void drain()
}

async function drain(): Promise<void> {
  if (working) return
  working = true
  try {
    for (;;) {
      const job = [...pending.values()].find((waiting) => knownCategory(waiting) !== null || canCall('sonnet'))
      if (job === undefined) break
      pending.delete(job.sessionId)
      // While one is being sorted, every collection queues it again: skip it if by now it is sorted or has just failed
      if (!isDue(job)) continue
      await classify(job)
      await save()
      onUpdate()
    }
  } catch (err) {
    // Saving failed (disk full, directory gone) and the like: stop this round, the next request picks the queue up again
    console.warn('[category] queue interrupted:', err)
  } finally {
    working = false
  }
}

async function askCategory(job: CategoryJob): Promise<Category> {
  const reply = await ask('sonnet', `${job.sessionId.slice(0, 8)} group`, CATEGORY_PROMPT, categoryInput(job))
  const category = parseCategory(reply)
  if (category === null) throw new Error(`no group name in the reply: ${reply.slice(0, 80)}`)
  return category
}

async function classify(job: CategoryJob): Promise<void> {
  const entry = entries[job.sessionId] ??= { category: null, key: null, template: null, failedAt: null, failures: 0, seenAt: Date.now() }
  try {
    entry.category = knownCategory(job) ?? (await askCategory(job))
    entry.key = keyOf(job.opening)
    entry.template = templateOf(job)
    entry.failedAt = null
    entry.failures = 0
    lastFailure = null
  } catch (err) {
    // A session already in a group stays there, a new one stays under "Not sorted yet"; retried after a while, longer
    // after each failure in a row
    entry.failedAt = Date.now()
    entry.failures += 1
    lastFailure = (err as Error).message
    console.warn(`[category] ${job.sessionId.slice(0, 8)}: ${(err as Error).message}`)
  }
}

async function save(): Promise<void> {
  const now = Date.now()
  for (const [sessionId, entry] of Object.entries(entries)) if (now - entry.seenAt > FORGET_MS) delete entries[sessionId]
  await writeState(FILE, entries)
}
