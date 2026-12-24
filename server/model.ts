// The only place flightstrip calls a model: one `claude -p` run, plain text in, plain text out.
// Todos, progress and job names use Haiku (brief.ts); sorting sessions into groups uses Sonnet (categories.ts).
// Each model has its own hourly cap and cost guard, so one stopping doesn't stop the other. One process at a time: each
// is about 170 MB and half a core for a few seconds
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { memoryTight } from './alerts.ts'
import { config } from './config.ts'
import { serverT } from './lang.ts'

const runFile = promisify(execFile)

export type Model = 'haiku' | 'sonnet'

interface Budget {
  /** Runaway guard: at most this many calls per hour */
  perHour: number
  /** A single call costing more than this switches the model off */
  maxCostUsd: number
  /** The same limit for a Claude Code without --safe-mode, where every call carries thousands of extra tokens */
  maxCostUnsafeUsd: number
  recentCalls: number[]
  /** Set when the cost guard trips: what that call cost and how many turns it took */
  tripped: { cost: number | undefined; turns: number | undefined } | null
}

const budgets: Record<Model, Budget> = {
  haiku: { perHour: 90, maxCostUsd: 0.02, maxCostUnsafeUsd: 0.02, recentCalls: [], tripped: null },
  sonnet: { perHour: 30, maxCostUsd: 0.03, maxCostUnsafeUsd: 0.1, recentCalls: [], tripped: null },
}

const HOUR_MS = 3_600_000
const CALL_TIMEOUT_MS = 90_000
// The first retry after a failure waits this long; each further failure doubles it, up to RETRY_MAX_MS
const RETRY_AFTER_MS = 15 * 60_000
const RETRY_MAX_MS = 4 * HOUR_MS

/** Backoff: after `failures` failures in a row, how long until the next try */
export function retryDelay(failures: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_AFTER_MS * 2 ** Math.max(0, failures - 1))
}

/** Why this model isn't being called right now (the cost guard, the hourly cap); null while it is. Memory pressure is
 *  separate, see memoryTight */
export function pausedReason(model: Model, now = Date.now()): string | null {
  const budget = budgets[model]
  if (budget.tripped !== null) return serverT('model.paused.cost', { cost: String(budget.tripped.cost ?? '?'), turns: String(budget.tripped.turns ?? '?') })
  budget.recentCalls = budget.recentCalls.filter((at) => now - at <= HOUR_MS)
  if (budget.recentCalls.length < budget.perHour) return null
  const resume = new Date(budget.recentCalls[0] + HOUR_MS)
  return serverT('model.paused.hourly', { count: budget.perHour, time: `${resume.getHours()}:${String(resume.getMinutes()).padStart(2, '0')}` })
}

/** Whether a call can start now. While memory is tight no process is started; what is waiting stays queued, and the
 *  next collection knocks again */
export function canCall(model: Model): boolean {
  return pausedReason(model) === null && !memoryTight()
}

interface Reply {
  result?: string
  is_error?: boolean
  num_turns?: number
  total_cost_usd?: number
}

function parseReply(stdout: string): Reply | null {
  try {
    return JSON.parse(stdout) as Reply
  } catch {
    return null
  }
}

// --safe-mode leaves out CLAUDE.md files and the skills list, which a text rewrite has no use for. Measured 2026-12-24:
// they were about 8,500 tokens a call, and without them a Sonnet call went from 0.04 to 0.004 USD.
// A Claude Code from before the flag refuses to start with it, so after that error the calls go on without it
let safeMode = true
const NO_SAFE_MODE = /unknown option.*--safe-mode/i

/** One call over the cost limit, or more than one turn (it must not use tools), switches the model off */
function guardCost(model: Model, reply: Reply): void {
  const budget = budgets[model]
  if ((reply.total_cost_usd ?? 0) > (safeMode ? budget.maxCostUsd : budget.maxCostUnsafeUsd) || (reply.num_turns ?? 0) > 1) {
    budget.tripped = { cost: reply.total_cost_usd, turns: reply.num_turns }
    console.warn(`[model] one ${model} call cost ${reply.total_cost_usd} USD over ${reply.num_turns} turns, more than expected; ${model} is now off`)
  }
}

interface RunFailure extends Error {
  stdout?: string
  stderr?: string
  code?: number | string
  killed?: boolean
}

async function run(model: Model, systemPrompt: string, input: string): Promise<string> {
  budgets[model].recentCalls.push(Date.now())
  const child = runFile(
    'claude',
    [
      '-p', '--model', model, '--output-format', 'json', '--no-session-persistence',
      ...(safeMode ? ['--safe-mode'] : []),
      // No tools, no MCP, none of your hooks: a one-shot plain-text rewrite, so the conversation content can't touch anything
      '--tools', '', '--strict-mcp-config', '--setting-sources', 'project',
      '--system-prompt', systemPrompt,
    ],
    { cwd: config.stateDir, timeout: CALL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, MAX_THINKING_TOKENS: '0' } },
  )
  // A process that exits without reading its input breaks the pipe; the exit itself is what gets reported below
  child.child.stdin?.on('error', () => {})
  child.child.stdin?.end(input)
  return (await child).stdout
}

async function call(model: Model, label: string, systemPrompt: string, input: string): Promise<string> {
  let stdout: string
  try {
    stdout = await run(model, systemPrompt, input).catch((err: RunFailure) => {
      if (!safeMode || !NO_SAFE_MODE.test(err.stderr ?? '')) throw err
      safeMode = false
      console.warn('[model] this Claude Code has no --safe-mode: calls go on without it and cost more; updating Claude Code fixes that')
      return run(model, systemPrompt, input)
    })
  } catch (err) {
    // A non-zero exit often still prints JSON (is_error, what the call cost): it goes through the cost guard all the
    // same, and the log gets the real cause instead of a bare "Command failed"
    const failure = err as RunFailure
    const reply = parseReply(failure.stdout ?? '')
    if (reply !== null) guardCost(model, reply)
    const how = failure.killed ? 'timed out' : `exit code ${failure.code ?? '?'}`
    const why = reply?.result ?? ((failure.stderr ?? '').trim().split('\n').at(-1) || failure.message.split('\n')[0])
    throw new Error(`${label}: the ${model} call failed (${how}): ${why.slice(0, 300)}`)
  }
  const reply = parseReply(stdout)
  if (reply === null) throw new Error(`${label}: ${model}'s output isn't JSON: ${stdout.slice(0, 200)}`)
  guardCost(model, reply)
  // Log the cost of every call on one line so the log can be reconciled
  console.log(`[model] ${model} ${label} ${reply.total_cost_usd ?? '?'} USD`)
  if (reply.is_error === true || typeof reply.result !== 'string') throw new Error(`${label}: ${model} returned no result: ${String(reply.result ?? stdout).slice(0, 200)}`)
  return reply.result
}

let lastCall: Promise<unknown> = Promise.resolve()

/** Runs after the previous call has finished */
export function ask(model: Model, label: string, systemPrompt: string, input: string): Promise<string> {
  const turn = lastCall.then(() => call(model, label, systemPrompt, input))
  lastCall = turn.catch(() => {})
  return turn
}
