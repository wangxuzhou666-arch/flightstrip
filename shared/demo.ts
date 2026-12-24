// Demo mode (`flightstrip --demo` / FLIGHTSTRIP_DEMO=1, and the static GitHub Pages build): fictional sessions for trying
// the dashboard without any Claude Code data, and for screenshots. Everything here is invented: a person with a job
// (harbor-app), an online shop of their own (acme-shop), and a few things on the side, so every group has a session.
//
// The fixtures are typed against types.ts, so a field added to AgentStrip fails the type check here instead of
// silently missing from the demo. Surface labels, the "waiting for you" prefix and the bay ordering are NOT
// duplicated here: board.ts adds them to the strips below, the same way collect.ts does for real sessions.
// The fixture text itself (names, goals, progress) is English and shown as is in both languages; only text that is page
// chrome, like the line after a retire in the demo, goes through the dictionary.
// It sits in shared/ and imports nothing from Node, because the browser build imports it too.
//
// Time: every timestamp is "minutes before BASE", where BASE follows the clock but snaps back every LOOP_MS. So "running
// for 9 min" and "waiting for 8 min" counters tick up while you watch, and a demo left open all day still looks fresh instead
// of drifting out of the 3-hour window.
import { ActionError } from './actionError.ts'
import type { Translate } from './i18n/index.ts'
import type { AgentStrip, Hog, MachineReading, UsageReading } from './types.ts'

const MINUTE = 60_000
const MB = 1024 ** 2
const GiB = 1024 ** 3
// Disks are sold and shown (Finder, df -H) in decimal units
const GB = 1000 ** 3
const LOOP_MS = 12 * MINUTE
const STARTED_AT = Date.now()

/** Where Claude Code says the session runs; null = background session */
export type DemoEntrypoint = 'claude-vscode' | 'cli' | 'claude-desktop' | null

export interface DemoStrip extends Omit<AgentStrip, 'surface'> {
  entrypoint: DemoEntrypoint
  /** What the session waits on (the value `claude agents` reports), when stateKind is 'needs'; `now` is then the question */
  waitingFor?: string
}

const SESSION_IDS = Object.freeze({
  auth: 'de100001-7e57-4000-8000-000000000001',
  e2e: 'de100002-7e57-4000-8000-000000000002',
  node: 'de100003-7e57-4000-8000-000000000003',
  orders: 'de100004-7e57-4000-8000-000000000004',
  webhooks: 'de100005-7e57-4000-8000-000000000005',
  raft: 'de100006-7e57-4000-8000-000000000006',
  audit: 'de100007-7e57-4000-8000-000000000007',
  photos: 'de100008-7e57-4000-8000-000000000008',
  trip: 'de100009-7e57-4000-8000-000000000009',
})

const DEMO_SESSION_IDS: ReadonlySet<string> = new Set(Object.values(SESSION_IDS))

const JOB = { project: 'harbor-app', cwd: '~/work/harbor-app', category: 'work' } as const
const SHOP = { project: 'acme-shop', cwd: '~/projects/acme-shop', category: 'startup' } as const

// In-memory only, like every other demo write
const renamed = new Map<string, string>()
const stoppedAt = new Map<string, number>()

export function isDemoSession(sessionId: string): boolean {
  return DEMO_SESSION_IDS.has(sessionId)
}

export function renameDemoSession(sessionId: string, name: string): void {
  renamed.set(sessionId, name)
}

/** The demo's stand-in for `claude stop`: the session stops running, so retiring it sticks */
export function stopDemoSession(sessionId: string, now: number): void {
  stoppedAt.set(sessionId, now)
}

export function demoUsage(now: number): UsageReading {
  return {
    source: 'statusline',
    at: now - 40_000,
    week: { percent: 41, resetsAt: now + 3 * 24 * 60 * MINUTE + 2 * 60 * MINUTE },
    fiveHour: { percent: 27, resetsAt: now + 2 * 60 * MINUTE + 10 * MINUTE },
  }
}

/** A machine under moderate load: the CPU line moves a little on every refresh */
export function demoMachine(now: number): MachineReading {
  return {
    at: now,
    cpuPercent: 34 + 6 * Math.sin(now / 11_000),
    cores: 10,
    memory: { usedBytes: 12.6 * GiB, totalBytes: 16 * GiB, pressure: 'normal', swapUsedBytes: 1.2 * GiB },
    disk: { freeBytes: 182 * GB, totalBytes: 494 * GB },
  }
}

// The memory ranking: what a busy laptop running these sessions might show. Pausing, resuming and ending change only
// this in-memory state; the demo never signals a real process
const hogState = new Map<string, 'paused' | 'ended'>()

export function demoHogs(now: number, t: Translate): Hog[] {
  const app = (key: string, name: string, memoryBytes: number, cpuPercent: number, processes: number, hostedSessions = 0): Hog => ({
    key: `app:${key}`, name, kind: 'app', memoryBytes, cpuPercent, processes, stopped: 0, owner: null, killable: true, pausable: false, paused: false, hostedSessions,
  })
  const system = (name: string, memoryBytes: number, cpuPercent: number, processes: number): Hog => ({
    ...app(name, name, memoryBytes, cpuPercent, processes), kind: 'system', killable: false,
  })
  const ranking: Hog[] = [
    app('code', 'Visual Studio Code', 3.4 * GiB, 14 + 4 * Math.sin(now / 13_000), 38, 3),
    {
      key: 'sessions', name: t('hogs.sessionsName'), kind: 'sessions', memoryBytes: 2.4 * GiB, cpuPercent: 22 + 6 * Math.sin(now / 7_000),
      processes: 46, stopped: 0, owner: null, killable: false, pausable: false, paused: false, hostedSessions: 7,
    },
    app('chrome', 'Google Chrome', 2.1 * GiB, 9, 24),
    {
      // The same Playwright run as the background job on the "Fix flaky checkout e2e test" card
      key: 'job:demo-playwright', name: 'playwright', kind: 'job', memoryBytes: 1.6 * GiB, cpuPercent: 230 + 40 * Math.sin(now / 9_000),
      processes: 9, stopped: 0, owner: 'Fix flaky checkout e2e test', killable: true, pausable: true, paused: false, hostedSessions: 0,
    },
    app('docker', 'Docker Desktop', 1.3 * GiB, 6, 11),
    system('WindowServer', 520 * MB, 11, 1),
    app('slack', 'Slack', 480 * MB, 1, 7),
    system('kernel_task', 380 * MB, 7, 1),
    // Small but busy: the ranking adds the CPU leaders a memory ranking would leave out
    system('mds_stores', 64 * MB, 85, 1),
  ]
  return ranking.flatMap((hog) => {
    const state = hogState.get(hog.key)
    if (state === 'ended') return []
    return state === 'paused' ? [{ ...hog, paused: true, stopped: hog.processes, cpuPercent: 0 }] : [hog]
  })
}

/** End, pause or resume a row of the demo ranking, refused under the same rules as the real one */
export function actOnDemoHog(key: string, action: 'end' | 'pause' | 'resume', now: number, t: Translate): void {
  const hog = demoHogs(now, t).find((candidate) => candidate.key === key)
  if (hog === undefined) throw new ActionError(409, t('hogs.error.gone'))
  if (action === 'end' && !hog.killable) throw new ActionError(403, t('hogs.error.notKillable', { name: hog.name }))
  if (action !== 'end' && !hog.pausable) throw new ActionError(403, t('hogs.error.notPausable', { name: hog.name }))
  if (action === 'end') hogState.set(key, 'ended')
  else if (action === 'pause') hogState.set(key, 'paused')
  else hogState.delete(key)
}

function worktree(repo: { cwd: string }, name: string, lastAt: number): AgentStrip['worktrees'][number] {
  return { path: `${repo.cwd}/.claude/worktrees/${name}`, name, lastAt, exists: true }
}

function pullRequest(repo: { project: string }, number: number, state: string, review: string | null, checks: 'pass' | 'fail' | 'pending'): NonNullable<AgentStrip['pr']> {
  return { number, url: `https://example.com/${repo.project}/pull/${number}`, state, review, checks }
}

/** The one place the fixture strips are built; `now` is the real clock, `base` the looping one */
export function demoStrips(now: number, t: Translate): DemoStrip[] {
  const base = now - ((now - STARTED_AT) % LOOP_MS)
  const ago = (minutes: number): number => base - minutes * MINUTE
  const strips = buildStrips(now, ago)
  return strips.map((strip) => applyWrites(strip, t))
}

function applyWrites(strip: DemoStrip, t: Translate): DemoStrip {
  const name = renamed.get(strip.sessionId) ?? strip.name
  const stopped = stoppedAt.get(strip.sessionId)
  if (stopped === undefined) return { ...strip, name }
  return {
    ...strip,
    name,
    stateKind: 'idle',
    bay: 'done',
    now: t('demo.stopped'),
    stateSince: null,
    updatedAt: stopped,
    segments: strip.segments.map((segment) => ({ ...segment, to: Math.min(segment.to, stopped) })),
    background: null,
  }
}

function buildStrips(now: number, ago: (minutes: number) => number): DemoStrip[] {
  return [
    {
      sessionId: SESSION_IDS.auth, shortId: 'de100001', kind: 'interactive', entrypoint: 'claude-vscode',
      name: 'Migrate auth to OAuth2', ...JOB, branch: 'feat/oauth2-login',
      bay: 'needs', stateKind: 'needs', waitingFor: 'input needed',
      now: 'Should sign-in support Google only, or Google and GitHub? GitHub needs a second set of client credentials in staging.',
      lastPrompt: 'Start with the login flow and keep the existing session cookies working.',
      goal: 'Replace our homegrown password login with OAuth2 sign-in without logging out existing users.',
      todos: [
        { text: 'Add OAuth2 provider config and the callback route', done: true },
        { text: 'Map provider accounts to existing user records', done: true },
        { text: 'Keep existing session cookies valid during the rollout', done: false },
        { text: 'Decide which providers to launch with', done: false },
        { text: 'Remove the old password form', done: false },
      ],
      todoSource: 'session',
      todosDoneEarlier: 0,
      progress: 'The callback route and account mapping work against the staging provider. Waiting on which sign-in providers to launch with; the cookie migration comes next.',
      progressAt: ago(6),
      worktrees: [worktree(JOB, 'oauth2-login', ago(8))],
      stateSince: ago(7), updatedAt: ago(7), startedAt: ago(95),
      segments: [
        { from: ago(95), to: ago(80), state: 'working' },
        { from: ago(70), to: ago(48), state: 'working' },
        { from: ago(40), to: ago(7), state: 'working' },
        { from: ago(7), to: now, state: 'needs' },
      ],
      events: [
        { at: ago(7), actor: 'agent', state: null, text: 'Should sign-in support Google only, or Google and GitHub? GitHub needs a second set of client credentials in staging.' },
        { at: ago(9), actor: 'agent', state: null, text: 'Account mapping is done: existing users are matched by verified email, new users get a fresh record.' },
        { at: ago(41), actor: 'you', state: null, text: 'Looks good, keep going. Use the staging provider for now.' },
      ],
      subagents: [], background: null, pages: [], pr: null, contextTokens: 88_000, memoryBytes: 410 * MB,
    },
    {
      sessionId: SESSION_IDS.e2e, shortId: 'de100002', kind: 'interactive', entrypoint: 'claude-vscode',
      name: 'Fix flaky checkout e2e test', ...SHOP, branch: 'fix/flaky-checkout-e2e',
      // The chat has stopped and a background job still runs, so the session isn't finished
      bay: 'working', stateKind: 'idle',
      now: 'Started the 50-run loop in the background. I will pick this up when it finishes.',
      lastPrompt: 'The checkout spec fails about once a day in CI. Find out why and fix it.',
      goal: 'The checkout spec fails about once a day in CI. Find out why and fix it.',
      todos: [
        { text: 'Reproduce the flaky failure locally', done: true },
        { text: 'Find what the test races against', done: true },
        { text: 'Fix the wait in the payment step', done: false },
        { text: 'Run the spec 50 times without a failure', done: false },
      ],
      todoSource: 'session',
      todosDoneEarlier: 0,
      progress: 'The failure reproduces about once in 12 runs: the payment iframe is not ready when the test clicks Pay. Switched to an explicit wait and started a 50-run check.',
      progressAt: ago(3),
      worktrees: [worktree(SHOP, 'fix-flaky-checkout', ago(2))],
      stateSince: null, updatedAt: ago(2), startedAt: ago(42),
      segments: [
        { from: ago(42), to: ago(33), state: 'working' },
        { from: ago(30), to: ago(2), state: 'working' },
      ],
      events: [
        { at: ago(2), actor: 'agent', state: null, text: 'Started the 50-run loop in the background. I will pick this up when it finishes.' },
        { at: ago(4), actor: 'agent', state: null, text: 'Replaced the fixed 500 ms sleep with a wait for the payment iframe to finish loading.' },
        { at: ago(15), actor: 'agent', state: null, text: 'Reproduced it: 1 failure in 12 runs, always on the Pay click.' },
        { at: ago(42), actor: 'you', state: null, text: 'The checkout spec fails about once a day in CI. Find out why and fix it.' },
      ],
      subagents: [],
      background: { name: 'Run the checkout spec 50 times', status: 'running', at: ago(9) },
      pages: [{ url: 'http://localhost:3910/checkout', label: 'localhost:3910/checkout', lastAt: ago(16), live: true }],
      pr: pullRequest(SHOP, 482, 'OPEN', null, 'pending'), contextTokens: 120_000, memoryBytes: 1.9 * GiB,
    },
    {
      sessionId: SESSION_IDS.node, shortId: 'de100003', kind: 'interactive', entrypoint: 'cli',
      name: 'Upgrade services to Node 22', ...JOB, branch: 'chore/node-22',
      bay: 'working', stateKind: 'working',
      now: 'Waiting for the billing and search upgrades to report back',
      lastPrompt: 'Upgrade every service to Node 22. Do the services in parallel and keep CI green.',
      goal: 'Upgrade every service to Node 22. Do the services in parallel and keep CI green.',
      todos: [
        { text: 'List every service still pinned to Node 18 or 20', done: true },
        { text: 'Upgrade the base Docker image', done: true },
        { text: 'Upgrade each service and fix what breaks', done: false },
        { text: 'Get CI green on all services', done: false },
        { text: 'Update the deployment docs', done: false },
      ],
      todoSource: 'haiku',
      todosDoneEarlier: 0,
      progress: 'Seven services were still on older Node versions. The base image is on Node 22; two services are being upgraded in parallel and one test suite needed a mock fix.',
      progressAt: ago(5),
      worktrees: [worktree(JOB, 'node22-billing', ago(1)), worktree(JOB, 'node22-search', ago(3))],
      stateSince: ago(55), updatedAt: now - 3_000, startedAt: ago(118),
      segments: [
        { from: ago(118), to: ago(96), state: 'working' },
        { from: ago(88), to: ago(61), state: 'working' },
        { from: ago(55), to: now, state: 'working' },
      ],
      events: [
        { at: ago(1), actor: 'agent', state: null, text: 'Billing: the upgrade builds, 3 tests still fail on the date mock.' },
        { at: ago(5), actor: 'agent', state: null, text: 'Started one agent per service so the upgrades run in parallel.' },
        { at: ago(60), actor: 'you', state: null, text: 'Do the services in parallel and keep CI green.' },
      ],
      subagents: [
        { id: 'sa-billing', agentType: 'general-purpose', description: 'Upgrade the billing service and fix failing tests', running: true },
        { id: 'sa-search', agentType: 'general-purpose', description: 'Upgrade the search service', running: true },
        { id: 'sa-scan', agentType: 'Explore', description: 'List services still pinned to Node 18 in Dockerfiles', running: false },
      ],
      background: null,
      pages: [], pr: null, contextTokens: 320_000, memoryBytes: 640 * MB,
    },
    {
      sessionId: SESSION_IDS.orders, shortId: 'de100004', kind: 'interactive', entrypoint: 'cli',
      name: 'Refactor order service', ...SHOP, branch: 'refactor/order-service',
      bay: 'needs', stateKind: 'idle',
      now: 'Refactor is done and the unit tests pass. The load test failed: p95 latency on order creation went from 180 ms to 410 ms.',
      lastPrompt: 'Split the order service into smaller modules, then load-test it before we merge.',
      goal: 'Split the order service into smaller modules, then load-test it before we merge.',
      todos: [
        { text: 'Split pricing and inventory out of the order service', done: true },
        { text: 'Keep the public API unchanged', done: true },
        { text: 'Get the unit tests green', done: true },
        { text: 'Confirm the load test stays within the latency budget', done: false },
      ],
      todoSource: 'session',
      todosDoneEarlier: 0,
      progress: 'The split is finished and the unit tests pass. The 10-minute load test failed: order creation is more than twice as slow, probably from the extra pricing lookup per line item.',
      progressAt: ago(44),
      worktrees: [worktree(SHOP, 'refactor-orders', ago(46))],
      stateSince: null, updatedAt: ago(46), startedAt: ago(160),
      segments: [
        { from: ago(160), to: ago(131), state: 'working' },
        { from: ago(120), to: ago(92), state: 'working' },
        { from: ago(80), to: ago(46), state: 'working' },
      ],
      events: [
        { at: ago(46), actor: 'agent', state: null, text: 'Refactor is done and the unit tests pass. Started the load test in the background.' },
        { at: ago(82), actor: 'you', state: null, text: 'Looks good. Load-test it before we merge.' },
      ],
      subagents: [],
      background: { name: 'Load test order creation', status: 'failed', at: ago(41) },
      pages: [], pr: pullRequest(SHOP, 473, 'OPEN', 'REVIEW_REQUIRED', 'fail'), contextTokens: 430_000, memoryBytes: 280 * MB,
    },
    {
      sessionId: SESSION_IDS.webhooks, shortId: 'de100005', kind: 'interactive', entrypoint: 'claude-vscode',
      name: 'Add retries to payment webhooks', ...SHOP, branch: 'feat/webhook-retries',
      bay: 'done', stateKind: 'idle',
      now: 'Webhook retries are in, with exponential backoff and a dead-letter queue. All 34 tests pass and the PR is ready for review.',
      lastPrompt: 'Retry failed payment webhooks with backoff, and park the ones that never succeed.',
      goal: 'Retry failed payment webhooks with backoff, and park the ones that never succeed.',
      todos: [
        { text: 'Retry failed deliveries with exponential backoff', done: true },
        { text: 'Move deliveries that keep failing to a dead-letter queue', done: true },
        { text: 'Add tests for the retry schedule', done: true },
        { text: 'Open a PR', done: true },
      ],
      todoSource: 'haiku',
      todosDoneEarlier: 0,
      progress: 'Retries use exponential backoff for up to 6 hours, then the delivery moves to a dead-letter queue. 34 tests pass and the PR is open.',
      progressAt: ago(22),
      worktrees: [worktree(SHOP, 'webhook-retries', ago(30))],
      stateSince: null, updatedAt: ago(22), startedAt: ago(80),
      segments: [
        { from: ago(75), to: ago(60), state: 'working' },
        { from: ago(55), to: ago(22), state: 'working' },
      ],
      events: [
        { at: ago(22), actor: 'agent', state: null, text: 'Webhook retries are in, with exponential backoff and a dead-letter queue. All 34 tests pass and the PR is ready for review.' },
        { at: ago(56), actor: 'you', state: null, text: 'Cap the retries at 6 hours, then park the delivery.' },
      ],
      subagents: [], background: null, pages: [], pr: pullRequest(SHOP, 479, 'OPEN', 'APPROVED', 'pass'), contextTokens: 204_000, memoryBytes: 230 * MB,
    },
    {
      sessionId: SESSION_IDS.raft, shortId: 'de100006', kind: 'interactive', entrypoint: 'claude-desktop',
      name: 'Understand how Raft picks a leader', project: 'distributed-systems', cwd: '~/courses/distributed-systems', category: 'learning', branch: null,
      bay: 'idle', stateKind: 'idle',
      now: 'You got 9 of 10 practice questions right. The one to review: why a candidate steps down when it sees a newer term.',
      lastPrompt: 'Quiz me on it, ten questions, hardest last.',
      goal: 'Explain how Raft elects a leader, then quiz me on it. My midterm is on Tuesday.',
      todos: [
        { text: 'Walk through one election step by step', done: true },
        { text: 'Show what happens when the vote splits', done: true },
        { text: 'Answer ten practice questions', done: true },
        { text: 'Review the one I got wrong', done: false },
      ],
      todoSource: 'haiku',
      todosDoneEarlier: 0,
      progress: 'The walkthrough and the quiz are done, with 9 of 10 answers right. One question about newer terms is left to review.',
      progressAt: ago(300),
      worktrees: [],
      stateSince: null, updatedAt: ago(300), startedAt: ago(420),
      segments: [], events: [
        { at: ago(300), actor: 'agent', state: null, text: 'You got 9 of 10 practice questions right. The one to review: why a candidate steps down when it sees a newer term.' },
        { at: ago(330), actor: 'you', state: null, text: 'Quiz me on it, ten questions, hardest last.' },
      ],
      subagents: [], background: null, pages: [], pr: null, contextTokens: 61_000, memoryBytes: 190 * MB,
    },
    {
      sessionId: SESSION_IDS.trip, shortId: 'de100009', kind: 'interactive', entrypoint: 'claude-desktop',
      name: 'Plan a week in Lisbon', project: null, cwd: '~', category: 'life', branch: null,
      bay: 'done', stateKind: 'idle',
      now: 'Here is a day-by-day plan with one rainy-day swap. The Sintra day needs train tickets; everything else can wait.',
      lastPrompt: 'Keep the mornings slow, and leave one day with nothing planned.',
      goal: 'Plan a week in Lisbon for two in April. We like food, tiles and long walks.',
      todos: [
        { text: 'Draft a day-by-day plan', done: true },
        { text: 'Pick a neighborhood to stay in', done: true },
        { text: 'Choose restaurants to book ahead', done: false },
      ],
      todoSource: 'haiku',
      todosDoneEarlier: 0,
      progress: 'The seven days are planned, with slow mornings and one free day. Next is choosing which restaurants to book ahead.',
      progressAt: ago(34),
      worktrees: [],
      stateSince: null, updatedAt: ago(34), startedAt: ago(58),
      segments: [{ from: ago(58), to: ago(34), state: 'working' }],
      events: [
        { at: ago(34), actor: 'agent', state: null, text: 'Here is a day-by-day plan with one rainy-day swap. The Sintra day needs train tickets; everything else can wait.' },
        { at: ago(40), actor: 'you', state: null, text: 'Keep the mornings slow, and leave one day with nothing planned.' },
      ],
      subagents: [], background: null, pages: [], pr: null, contextTokens: 34_000, memoryBytes: 170 * MB,
    },
    {
      sessionId: SESSION_IDS.audit, shortId: 'de100007', kind: 'background', entrypoint: null,
      name: 'Nightly dependency audit', ...JOB, branch: 'chore/dependency-audit',
      bay: 'working', stateKind: 'working',
      now: `Checking packages against the advisory database (${Math.min(212, 120 + Math.floor((now - ago(35)) / 15_000))} of 212 done)`,
      lastPrompt: null,
      goal: 'Audit all dependencies for known vulnerabilities and open a PR with the safe upgrades.',
      todos: [
        { text: 'Scan every dependency against the advisory database', done: false },
        { text: 'Pick the upgrades that do not change behavior', done: false },
        { text: 'Open a PR with the safe upgrades', done: false },
      ],
      todoSource: 'haiku',
      todosDoneEarlier: 0,
      progress: 'The scan found 3 vulnerable packages so far, all with a patch release available.',
      progressAt: ago(4),
      worktrees: [],
      stateSince: ago(35), updatedAt: now - 4_000, startedAt: ago(35),
      segments: [{ from: ago(35), to: now, state: 'working' }],
      events: [
        { at: ago(4), actor: 'agent', state: 'working', text: 'Scanning dependencies' },
        { at: ago(35), actor: 'agent', state: 'working', text: 'Started the audit' },
      ],
      subagents: [], background: null, pages: [], pr: null, contextTokens: 146_000, memoryBytes: 350 * MB,
    },
    {
      sessionId: SESSION_IDS.photos, shortId: 'de100008', kind: 'background', entrypoint: null,
      name: 'Back up the photo library', project: 'home-scripts', cwd: '~/projects/home-scripts', category: 'tools', branch: 'main',
      bay: 'needs', stateKind: 'failed',
      now: 'Stopped at photo 48,213: the backup drive is full',
      lastPrompt: null,
      goal: 'Copy the photo library to the backup drive and check that every file arrived intact.',
      todos: [
        { text: 'Copy the photos in batches', done: true },
        { text: 'Compare every copy with its original', done: false },
        { text: 'Write a list of anything missing', done: false },
      ],
      todoSource: 'haiku',
      todosDoneEarlier: 0,
      progress: 'About 48,000 photos are copied, then the backup drive ran out of space. It needs a bigger drive or older backups cleared before it can go on.',
      progressAt: ago(25),
      worktrees: [],
      stateSince: ago(26), updatedAt: ago(26), startedAt: ago(64),
      segments: [
        { from: ago(64), to: ago(26), state: 'working' },
        { from: ago(26), to: now, state: 'failed' },
      ],
      events: [
        { at: ago(26), actor: 'agent', state: 'failed', text: 'Stopped at photo 48,213: the backup drive is full' },
        { at: ago(64), actor: 'agent', state: 'working', text: 'Started copying' },
      ],
      subagents: [], background: null, pages: [], pr: null, contextTokens: null, memoryBytes: null,
    },
  ]
}
