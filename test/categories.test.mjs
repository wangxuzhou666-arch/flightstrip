// Sorting sessions into groups (server/categories.ts) and the one place models are called (server/model.ts), with a
// stand-in for `claude`: no model is called, and HOME and the state dir point at a temp dir.
//   G (groups): sorted from the first message on, again when the opening grows, then never; a scheduled task's template is
//     sorted once; a failure waits and keeps the old group.
//   M (model): a Claude Code without --safe-mode still works; the cost guard stops one model and leaves the other.
// The TypeScript is loaded through tsx, so this runs on every Node the package supports.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'fs-categories-')))
const state = join(home, 'state')
const bin = join(home, 'bin')
mkdirSync(state)
mkdirSync(bin)
const log = join(home, 'calls.jsonl')
const replyFile = join(home, 'reply.json')
writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (existsSync(${JSON.stringify(join(home, 'old-version'))}) && args.includes('--safe-mode')) {
  console.error("error: unknown option '--safe-mode'")
  process.exit(1)
}
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ model: args[args.indexOf('--model') + 1], safeMode: args.includes('--safe-mode'), input: readFileSync(0, 'utf8') }) + '\\n')
console.log(readFileSync(${JSON.stringify(replyFile)}, 'utf8'))
`)
chmodSync(join(bin, 'claude'), 0o755)
Object.assign(process.env, { HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), FLIGHTSTRIP_STATE_DIR: state, FLIGHTSTRIP_LANG: 'en', PATH: `${bin}:${process.env.PATH}` })
after(() => rmSync(home, { recursive: true, force: true }))

// One entry point, so both modules share one instance of model.ts
writeFileSync(join(home, 'entry.mts'), ['categories', 'model'].map((name) => `export * from ${JSON.stringify(new URL(`../server/${name}.ts`, import.meta.url).href)}`).join('\n'))
const { ask, categoryOf, groupingPausedReason, parseCategory, pausedReason, requestCategory, startCategories } = await tsImport(join(home, 'entry.mts'), import.meta.url)

const reply = (result, cost = 0.003) => writeFileSync(replyFile, JSON.stringify({ result, num_turns: 1, total_cost_usd: cost }))
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])
const job = (sessionId, ...opening) => ({ sessionId, title: 'Some conversation', cwd: '/home/me', opening })
async function until(check) {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((done) => setTimeout(done, 25))
  assert.ok(check())
}
/** Long enough for a call to have happened if one was going to */
const settle = () => new Promise((done) => setTimeout(done, 250))

let updates = 0

test('G1 the reply must name exactly one group', () => {
  assert.equal(parseCategory('startup\n'), 'startup')
  assert.equal(parseCategory('Group: Life.'), 'life')
  assert.equal(parseCategory('no idea'), null)
  assert.equal(parseCategory('either work or learning'), null)
  assert.equal(parseCategory('homework'), null, 'part of a word is not a name')
})

test('G2 sorted once you said something, asked again only when the opening grows, and saved', async () => {
  await startCategories(() => { updates += 1 })
  requestCategory(job('a'))
  await settle()
  assert.equal(calls().length, 0, 'nothing said yet')

  reply('life')
  requestCategory(job('a', 'See when I am free on Monday'))
  await until(() => updates === 1)
  assert.equal(categoryOf('a'), 'life')
  assert.equal(calls()[0].model, 'sonnet')
  assert.equal(calls()[0].safeMode, true)
  assert.match(calls()[0].input, /^Title: Some conversation\nFolder: \/home\/me\n\n.*\nMessage 1: See when I am free on Monday$/)

  reply('work')
  requestCategory(job('a', 'See when I am free on Monday'))
  await settle()
  assert.equal(calls().length, 1, 'same opening, no call')
  // Every collection asks again while one is being sorted; that must not buy a second call
  requestCategory(job('a', 'See when I am free on Monday', 'I have to set up an interview'))
  requestCategory(job('a', 'See when I am free on Monday', 'I have to set up an interview'))
  await until(() => updates === 2)
  await settle()
  assert.equal(calls().length, 2)
  assert.equal(categoryOf('a'), 'work')
  assert.equal(JSON.parse(readFileSync(join(state, 'categories.json'), 'utf8')).a.category, 'work')
})

test('G3 a scheduled task opening with the same template takes the known group without a call; a shared heading or a short opening is no template', async () => {
  const nightly = (day) => `This is the unattended nightly check for 2026-12-${day}: nobody is watching, so ask no questions`
  const before = calls().length
  reply('tools')
  requestCategory(job('cron-1', nightly(23)))
  await until(() => categoryOf('cron-1') === 'tools')
  reply('life')
  requestCategory(job('cron-2', nightly(24)))
  await until(() => categoryOf('cron-2') === 'tools')
  assert.equal(calls().length, before + 1)
  // Two different tasks handed over with the same long heading are sorted one by one
  const heading = 'Handoff from the previous conversation. Read all of it, restate the goal, then carry on with the next step below.'
  requestCategory(job('handoff-1', `${heading} Fix the build of the backup script.`))
  await until(() => categoryOf('handoff-1') === 'life')
  reply('work')
  requestCategory(job('handoff-2', `${heading} Prepare the review for Monday.`))
  await until(() => categoryOf('handoff-2') === 'work')

  reply('life')
  requestCategory(job('short-1', 'carry on'))
  await until(() => categoryOf('short-1') === 'life')
  reply('learning')
  requestCategory(job('short-2', 'carry on'))
  await until(() => categoryOf('short-2') === 'learning')
})

test('G4 a reply without a group is a failure: it waits before the next try, and a session already sorted keeps its group', async () => {
  const before = calls().length
  reply('hard to say')
  requestCategory(job('b', 'just chatting'))
  requestCategory(job('a', 'See when I am free on Monday', 'I have to set up an interview', 'and update my resume'))
  await until(() => calls().length === before + 2)
  await settle()
  assert.equal(categoryOf('b'), null)
  assert.equal(categoryOf('a'), 'work')
  assert.match(groupingPausedReason(), /no group name in the reply/, 'the board says why nothing gets sorted')
  requestCategory(job('b', 'just chatting'))
  await settle()
  assert.equal(calls().length, before + 2, 'no retry right away')
})

test('M1 a Claude Code from before --safe-mode: the call is repeated without it, later calls leave it out, and their higher cost is expected', async () => {
  writeFileSync(join(home, 'old-version'), '')
  reply('hello')
  assert.equal(await ask('haiku', 'test', 'system', 'input'), 'hello')
  assert.equal(await ask('haiku', 'test', 'system', 'input'), 'hello')
  assert.deepEqual(calls().slice(-2).map((call) => call.safeMode), [false, false])
  reply('tools', 0.04)
  requestCategory(job('old', 'tidy up my dotfiles'))
  await until(() => categoryOf('old') === 'tools')
  assert.equal(groupingPausedReason(), null, 'sorting goes on')
})

test('M2 one call over the cost limit stops Sonnet with a reason, and Haiku goes on', async () => {
  reply('learning', 1)
  requestCategory(job('c', 'study for the exam'))
  await until(() => groupingPausedReason() !== null)
  assert.match(groupingPausedReason(), /cost 1 USD.*off until flightstrip restarts/)
  assert.equal(pausedReason('haiku'), null)
  await settle()
  const before = calls().length
  requestCategory(job('d', 'cook dinner'))
  await settle()
  assert.equal(calls().length, before)
})
