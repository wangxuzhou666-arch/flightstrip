// Dashboard data shapes shared by server and client. The server only fills allowlisted fields here; auth tokens never come in.
import type { Category } from './categories.ts'
import type { Lang } from './i18n/index.ts'

/** State of a strip; decides the left-edge color and the timeline color */
export type StateKind = 'needs' | 'working' | 'done' | 'failed' | 'idle'

/** Which bay a strip sits in: needs = needs you (including failures and failed background jobs nobody has picked up),
 *  working = in progress (including sessions whose chat stopped but whose background jobs still run),
 *  done = just finished (activity within 3 hours), idle = idle */
export type Bay = 'needs' | 'working' | 'done' | 'idle'

/** One stretch on the timeline, epoch milliseconds */
export interface Segment {
  from: number
  to: number
  state: StateKind
}

export interface TimelineEvent {
  at: number
  actor: 'you' | 'agent'
  state: StateKind | null
  text: string
}

export interface SubagentRow {
  id: string
  agentType: string
  description: string
  running: boolean
}

export interface TodoItem {
  text: string
  /** The progress summary judged this item done */
  done: boolean
}

export interface WorktreeRef {
  path: string
  name: string
  lastAt: number
  /** Whether the directory still exists (the transcript keeps the path after a worktree is torn down) */
  exists: boolean
}

/** The background job a session's state rests on once its chat has stopped: still running, or failed with nobody having
 *  picked it up */
export interface BackgroundRef {
  /** Plain-language name written by Haiku; the session's own description until that is ready */
  name: string
  status: 'running' | 'failed'
  /** When it started (running) or ended (failed) */
  at: number
}

/** A local page the session opened */
export interface PageRef {
  url: string
  /** Short form such as localhost:3910/trend */
  label: string
  lastAt: number
  /** Whether the port is currently listening */
  live: boolean
}

export interface PrRef {
  number: number
  url: string
  state: string
  review: string | null
  checks: 'pass' | 'fail' | 'pending' | null
}

export interface AgentStrip {
  sessionId: string
  shortId: string
  kind: 'interactive' | 'background'
  /** Where the session runs (VS Code, Terminal…), already in the snapshot's language */
  surface: string
  name: string
  /** Repository name; null = the session runs in the home directory, which belongs to no project */
  project: string | null
  cwd: string
  branch: string | null
  bay: Bay
  stateKind: StateKind
  /** One line: what it is doing / what it is asking you (text the server writes is in the snapshot's language) */
  now: string
  lastPrompt: string | null
  /** Verbatim: for interactive sessions the first thing you said, for background sessions the dispatch instructions.
   *  Shown while the todos are not extracted yet */
  goal: string | null
  /** Todos; null = still being extracted (or never, when briefs are off) */
  todos: TodoItem[] | null
  /** session = written by the session itself via todo.mjs; haiku = extracted from your opening messages */
  todoSource: 'session' | 'haiku' | null
  /** Finished todos that are no longer in `todos`: todo.mjs keeps only the last few finished ones. 0 for Haiku's list */
  todosDoneEarlier: number
  /** Plain-language summary of the latest progress */
  progress: string | null
  progressAt: number | null
  /** Attached worktrees, most recently touched first */
  worktrees: WorktreeRef[]
  /** When the current state began (not cut off by the 3-hour window); used to show how long it has been waiting */
  stateSince: number | null
  updatedAt: number | null
  startedAt: number | null
  segments: Segment[]
  events: TimelineEvent[]
  subagents: SubagentRow[]
  /** null while the chat itself explains the state */
  background: BackgroundRef | null
  /** Local pages opened, most recent first */
  pages: PageRef[]
  pr: PrRef | null
  /** The group Sonnet sorted it into; null = not sorted yet (or never, when briefs are off) */
  category: Category | null
  /** Tokens in the current context: input of the latest main-conversation reply (including cache reads and writes)
   *  plus its output, as VS Code counts it; right after a compaction, the post-compaction size; null = unreadable */
  contextTokens: number | null
  /** Memory of the session's process plus everything it started; null when the process is not running or not sampled yet */
  memoryBytes: number | null
}

export interface RetiredRow {
  sessionId: string
  name: string
  kind: 'interactive' | 'background'
  retiredAt: number
}

/** The system's own judgment of how tight memory is (macOS only); null where there is none */
export type MemoryPressure = 'normal' | 'warn' | 'critical'

/** Load of the machine the dashboard runs on */
export interface MachineReading {
  at: number
  /** Busy share of all cores together over the last few seconds, 0–100; null before there are two samples */
  cpuPercent: number | null
  cores: number
  /** swapUsedBytes: the part moved out to disk (swap); null when it can't be read */
  memory: { usedBytes: number; totalBytes: number; pressure: MemoryPressure | null; swapUsedBytes: number | null }
  /** The volume holding the home directory; null when it can't be read */
  disk: { freeBytes: number; totalBytes: number } | null
}

/** One row of the memory ranking */
export interface Hog {
  /** What the page sends back to act on it */
  key: string
  name: string
  /** app = all processes of one application, or one process tree outside any application; job = a big task a session
   *  started; sessions = all Claude sessions together; system = processes of the operating system */
  kind: 'app' | 'job' | 'sessions' | 'system'
  /** The same figure as Activity Monitor's Memory column, including compressed and swapped-out pages */
  memoryBytes: number
  /** 100 = one full core */
  cpuPercent: number
  processes: number
  /** How many of them are stopped */
  stopped: number
  /** job: the name of the session that started it */
  owner: string | null
  /** Whether the board offers to end it */
  killable: boolean
  /** Whether it can be paused / resumed: tasks a session started can. A paused app would just hang with a spinner, so an
   *  app only offers Resume, when it holds a stopped process */
  pausable: boolean
  /** Some of its processes are paused (stopped), waiting for you to resume or end it */
  paused: boolean
  /** How many Claude sessions run inside it: ending it takes them along */
  hostedSessions: number
}

export interface UsageWindow {
  percent: number | null
  resetsAt: number | null
}

export interface UsageReading {
  /** Where the latest report came from. statusline: written when a terminal session refreshes its status bar;
   *  cache: the cache `claude -p /usage` refreshes on a timer (USAGE_REFRESH_MS in shared/defaults.ts) */
  source: 'statusline' | 'cache'
  at: number
  week: UsageWindow
  fiveHour: UsageWindow
}

export interface Snapshot {
  takenAt: number
  /** The language of the whole page: the client renders its own text in it, and the server wrote the text in the snapshot in it */
  lang: Lang
  windowMs: number
  strips: AgentStrip[]
  retired: RetiredRow[]
  usage: UsageReading | null
  machine: MachineReading | null
  /** The memory ranking, biggest first; null before the first sample */
  hogs: Hog[] | null
  /** Memory is tight, so the dashboard holds its own model calls: todos, progress and grouping pause */
  briefsHeld: boolean
  /** Haiku is stopped for another reason (switched off by the cost guard, the hourly cap reached): the reason, for
   *  people; null while it writes as usual */
  briefsPaused: string | null
  /** Why sorting new sessions into groups is stopped, for people; null while it runs as usual */
  groupingPaused: string | null
  error: string | null
  /** False when FLIGHTSTRIP_BRIEFS=off: todos then come only from the session, progress stays empty and nothing is
   *  grouped, so the UI must not show a "still extracting" or "not sorted yet" state */
  briefsEnabled: boolean
  /** Token count at which the context meter reads "full" (FLIGHTSTRIP_CONTEXT_LINE); the client derives the warning threshold from it */
  contextLine: number
}
