// JSON files in the state directory. An unreadable file gives the fallback; a write goes to a temp file that is then
// renamed, so a process killed halfway never leaves half a file.
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from './config.ts'

export async function readState(name: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(config.stateDir, name), 'utf8'))
  } catch {
    // Missing on a first run, corrupt after a hand edit: both are rebuilt as the board is used
    return null
  }
}

export async function writeState(name: string, value: unknown): Promise<void> {
  const path = join(config.stateDir, name)
  const temp = `${path}.tmp`
  await writeFile(temp, JSON.stringify(value))
  await rename(temp, path)
}
