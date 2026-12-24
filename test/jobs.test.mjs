// Background jobs, read off real files: how one is found in a transcript, and what ends it. The pieces the server runs
// on every refresh (server/transcript.ts, then server/jobs.ts) are called directly; HOME points at a temp dir.
//   S (start): both ways of starting one count, also when the start lies outside the part of the transcript read first.
//   E (end): each ending signal ends one; a process still writing the output outranks an exit line; a later notice or a
//     later write corrects an ending read off the output file; long-ended jobs are cleared.
// The TypeScript is loaded through tsx, so this runs on every Node the package supports.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'fs-jobs-')))
const lane = join(home, '.claude', 'projects', 'lane')
const tasks = join(home, 'tasks')
mkdirSync(lane, { recursive: true })
mkdirSync(tasks)
Object.assign(process.env, { HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), FLIGHTSTRIP_STATE_DIR: join(home, 'state') })

const { digestTranscript } = await tsImport('../server/transcript.ts', import.meta.url)
const { jobsOf } = await tsImport('../server/jobs.ts', import.meta.url)

const children = []
after(() => {
  for (const child of children) child.kill()
  rmSync(home, { recursive: true, force: true })
})

// The checks that a process still writes an output file use lsof
const needsLsof = { skip: !['/usr/sbin/lsof', '/usr/bin/lsof'].some((path) => existsSync(path)) && 'needs lsof' }
const HOUR = 3_600_000
/** How much of a long transcript the first read parses */
const FIRST_READ = 768 * 1024
const now = () => new Date().toISOString()
const hoursAgo = (hours) => new Date(Date.now() - hours * HOUR).toISOString()

let sessions = 0
/** A session of its own. refresh() reads its transcript and jobs the way one pass of the server does */
function session() {
  sessions += 1
  const id = `cafe${String(sessions).padStart(4, '0')}-0000-4000-8000-00000000cafe`
  const path = join(lane, `${id}.jsonl`)
  const text = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
  return {
    path,
    write: (rows) => writeFileSync(path, text(rows)),
    append: (rows) => appendFileSync(path, text(rows)),
    refresh: async () => {
      const digest = await digestTranscript(id)
      const jobs = await jobsOf(digest?.jobs ?? {})
      return { digest, jobs, statuses: Object.fromEntries(jobs.map((job) => [job.id, job.status])) }
    },
  }
}

const output = (id) => join(tasks, `${id}.output`)
const startMessage = (id, foreground) => foreground
  ? `Command did not complete within its 120s timeout and was moved to the background (ID: ${id}). Output is being written to: ${output(id)}. You will be notified when it completes.`
  : `Command running in background with ID: ${id}. Output is being written to: ${output(id)}. You will be notified when it completes`
/** The two records that start a job: the call and its result. foreground = it ran past its timeout and was moved */
const launch = (id, at, { foreground = false, padding = '', toolUseResult = { stdout: padding, backgroundTaskId: id } } = {}) => [
  { type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: `tu-${id}`, name: 'Bash', input: { command: `run ${id}`, description: `Job ${id}`, run_in_background: !foreground } }], usage: { input_tokens: 10 } } },
  { type: 'user', timestamp: at, toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: `tu-${id}`, content: startMessage(id, foreground) }] } },
]
const notice = (id, status) => `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>tu-${id}</tool-use-id>\n<output-file>${output(id)}</output-file>\n<status>${status}</status>\n<summary>Background command finished</summary>\n</task-notification>`
const attached = (id, status, at) => ({ type: 'attachment', timestamp: at, isSidechain: false, attachment: { type: 'queued_command', prompt: notice(id, status), commandMode: 'task-notification' } })
const filler = (at, i) => ({ type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text: `Thinking step ${i}: ${'x'.repeat(1000)}` }], usage: { input_tokens: 10 } } })
const bytesOf = (row) => Buffer.byteLength(JSON.stringify(row)) + 1

/** A process with the output file as its stdout, as Claude Code starts one */
function writer(id) {
  const fd = openSync(output(id), 'a')
  const child = spawn('sleep', ['60'], { stdio: ['ignore', fd, 'ignore'] })
  closeSync(fd)
  children.push(child)
  return child
}

const stopped = (child) => new Promise((done) => {
  child.once('exit', done)
  child.kill()
})

test('S1 both ways of starting a job are tracked, every ending signal ends one, and only jobs with no ending are running', async () => {
  const s = session()
  const at = now()
  // id → what its output file holds; null = no file
  const outputs = {
    oldUserRow: 'done\n[exited with code 0]\n',
    attachmentRow: 'sh: foo: command not found\n[exited with code 127]\n',
    queueRow: 'ok\n[exited with code 0]\n',
    exitZero: 'built\n[exited with code 0]\n',
    exitOne: 'Error: boom\n[exited with code 1]\n',
    stillGoing: 'step 3 of 10\n',
    fileGone: null,
    stoppedByTaskStop: 'partial\n[killed]\n',
    timedOut: 'scanning…\n',
  }
  for (const [id, text] of Object.entries(outputs)) if (text !== null) writeFileSync(output(id), text)
  s.write([
    ...Object.keys(outputs).flatMap((id) => launch(id, at, id === 'oldUserRow' ? { toolUseResult: undefined } : { foreground: id === 'timedOut' })),
    // A foreground command that finished, whose output only quotes a launch message, starts no job
    { type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id: 'tu-quote', name: 'Bash', input: { command: 'grep ID log.txt', description: 'Search the log' } }], usage: { input_tokens: 10 } } },
    { type: 'user', timestamp: at, toolUseResult: { stdout: 'Command running in background with ID: quoted.' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu-quote', content: 'Command running in background with ID: quoted. Output is being written to: /x/quoted.output' }] } },
    // The format observed 2026-11-07: a user entry
    { type: 'user', timestamp: at, message: { content: [{ type: 'text', text: notice('oldUserRow', 'completed') }] } },
    // The format observed 2026-11-08: an attachment entry, and queue-operation entries (enqueue, then remove)
    attached('attachmentRow', 'failed', at),
    { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: notice('queueRow', 'completed') },
    { type: 'queue-operation', operation: 'remove', timestamp: at, content: notice('queueRow', 'completed') },
    // A notice for a job whose start isn't in the transcript adds nothing
    { type: 'queue-operation', operation: 'enqueue', timestamp: at, content: notice('neverStarted', 'completed') },
  ])

  const { jobs, statuses } = await s.refresh()
  assert.deepEqual(statuses, {
    oldUserRow: 'completed', attachmentRow: 'failed', queueRow: 'completed', exitZero: 'completed', exitOne: 'failed',
    stillGoing: 'running', stoppedByTaskStop: 'stopped', timedOut: 'running',
  }, 'a job whose output file is gone and that got no notice is left out')
  for (const job of jobs) assert.equal(job.endedAt === null, job.status === 'running', `${job.id}: an end time exactly when it ended`)
})

test('S2 started before the tail of a long transcript, which is all a first read parses', async () => {
  const s = session()
  const at = now()
  writeFileSync(output('earlyRunning'), 'epoch 4 of 20\n')
  writeFileSync(output('earlyEnded'), 'ok\n[exited with code 0]\n')
  writeFileSync(output('earlyTimedOut'), 'partial\n[killed]\n')
  const rows = [
    ...launch('earlyRunning', at), ...launch('earlyEnded', at), attached('earlyEnded', 'completed', at), ...launch('earlyTimedOut', at, { foreground: true }),
    ...Array.from({ length: 1200 }, (_, i) => filler(at, i)),
  ]
  assert.ok(rows.reduce((sum, row) => sum + bytesOf(row), 0) > FIRST_READ * 1.3, 'the job starts lie outside the tail')
  s.write(rows)
  assert.deepEqual((await s.refresh()).statuses, { earlyRunning: 'running', earlyEnded: 'completed', earlyTimedOut: 'stopped' })
})

test('S3 the start record straddles the boundary of that tail', async () => {
  const s = session()
  const at = now()
  writeFileSync(output('straddler'), 'step 1\n')
  // The result row carries 40 KB, and is followed by just under the tail minus 20 KB of conversation, so the tail's
  // first byte lands about 20 KB before the end of that row
  const [call, result] = launch('straddler', at, { padding: 'y'.repeat(40_000) })
  const later = []
  let laterBytes = 0
  for (let i = 0; laterBytes + bytesOf(filler(at, i)) <= FIRST_READ - 20_000; i += 1) {
    later.push(filler(at, i))
    laterBytes += bytesOf(later.at(-1))
  }
  const tailStart = bytesOf(call) + bytesOf(result) + laterBytes - FIRST_READ
  assert.ok(tailStart > bytesOf(call) && tailStart < bytesOf(call) + bytesOf(result), 'the boundary falls inside the result row')
  s.write([call, result, ...later])
  assert.deepEqual((await s.refresh()).statuses, { straddler: 'running' })
})

test('S4 a start record longer than the tail, still being written on the first read, counts once it is finished', async () => {
  const s = session()
  const at = now()
  writeFileSync(output('huge'), 'working\n')
  const [call, result] = launch('huge', at, { padding: 'z'.repeat(900_000) })
  // No newline after the result row yet
  writeFileSync(s.path, `${JSON.stringify(call)}\n${JSON.stringify(result)}`)
  await s.refresh()
  appendFileSync(s.path, '\n')
  s.append([filler(at, 0)])
  assert.deepEqual((await s.refresh()).statuses, { huge: 'running' })
})

test('S5 25 commands sent in one reply before the tail, with their results inside it', async () => {
  const s = session()
  const at = now()
  const ids = Array.from({ length: 25 }, (_, i) => `par${i}`)
  for (const id of ids) writeFileSync(output(id), 'working\n')
  const pairs = ids.map((id) => launch(id, at))
  const sent = { type: 'assistant', timestamp: at, message: { content: pairs.map(([call]) => call.message.content[0]), usage: { input_tokens: 10 } } }
  // About 600 KB between the reply and its results, then about 300 KB after them: the tail starts in between
  s.write([sent, ...Array.from({ length: 600 }, (_, i) => filler(at, i)), ...pairs.map(([, result]) => result), ...Array.from({ length: 300 }, (_, i) => filler(at, i))])
  assert.deepEqual((await s.refresh()).statuses, Object.fromEntries(ids.map((id) => [id, 'running'])))
})

test('S6 a long run of ended jobs does not push out an earlier one still running', async () => {
  const s = session()
  writeFileSync(output('longRun'), 'epoch 9 of 50\n')
  // 61 later jobs that were stopped, more than the 60 kept
  const later = Array.from({ length: 61 }, (_, i) => `stopped${i}`)
  for (const id of later) writeFileSync(output(id), 'partial\n[killed]\n')
  s.write([...launch('longRun', hoursAgo(31)), ...later.flatMap((id) => launch(id, hoursAgo(30))), filler(now(), 0)])
  const { longRun, ...others } = (await s.refresh()).statuses
  assert.equal(longRun, 'running')
  assert.ok(Object.values(others).every((status) => status === 'stopped'))
})

test('E1 an exit line in the job\'s own output does not end it while a process still writes there', needsLsof, async () => {
  const s = session()
  // A polling loop that printed the last line of another task's output, and is still going
  writeFileSync(output('poller'), 'other task: [exited with code 0]\n[exited with code 0]\n')
  const child = writer('poller')
  s.write(launch('poller', now()))
  assert.deepEqual((await s.refresh()).statuses, { poller: 'running' })

  await stopped(child)
  const deadline = Date.now() + 15_000
  let last = await s.refresh()
  while (last.statuses.poller === 'running' && Date.now() < deadline) {
    await new Promise((wait) => setTimeout(wait, 500))
    last = await s.refresh()
  }
  assert.deepEqual(last.statuses, { poller: 'completed' }, 'once nothing holds the file, the exit line ends the job')
})

test('E2 a reader left on the output keeps nothing running, and a later notice corrects an ending read off the file', needsLsof, async () => {
  const s = session()
  writeFileSync(output('watched'), 'partial\n[killed]\n')
  writeFileSync(output('corrected'), 'done\n[exited with code 0]\n')
  // Someone left `tail -f` on the stopped job's output: it holds the file open, but only for reading
  children.push(spawn('tail', ['-f', output('watched')], { stdio: 'ignore' }))
  s.write([...launch('watched', now()), ...launch('corrected', now())])
  assert.deepEqual((await s.refresh()).statuses, { watched: 'stopped', corrected: 'completed' })

  s.append([attached('corrected', 'failed', now())])
  assert.equal((await s.refresh()).statuses.corrected, 'failed', 'the notice wins over the output file')
})

test('E3 an ending read off the output file is decided again when the file changes afterwards', async () => {
  const s = session()
  writeFileSync(output('redecided'), 'step 1\n[exited with code 0]\n')
  s.write(launch('redecided', now()))
  assert.deepEqual((await s.refresh()).statuses, { redecided: 'completed' })
  // The exit line was the command's own output; it went on and was stopped later
  await new Promise((wait) => setTimeout(wait, 20))
  appendFileSync(output('redecided'), 'step 2\n[killed]\n')
  assert.deepEqual((await s.refresh()).statuses, { redecided: 'stopped' })
})

test('E4 one that ended long ago, read off its output file, is cleared even while the transcript stays the same', async () => {
  const s = session()
  writeFileSync(output('old'), 'partial\n[killed]\n')
  const ended = new Date(Date.now() - 30 * HOUR)
  utimesSync(output('old'), ended, ended)
  s.write([...launch('old', hoursAgo(31)), filler(now(), 0)])
  await s.refresh()
  assert.deepEqual((await s.refresh()).jobs, [], 'stopped 30 hours ago, past the window')
})
