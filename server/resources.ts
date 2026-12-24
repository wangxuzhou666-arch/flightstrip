// Machine load for the readings band.
// Sampled at most every SAMPLE_MS, however often the snapshot is rebuilt (several times a second while sessions write).
// Machine: CPU from the change in os.cpus() times since the last sample; memory from vm_stat on macOS (what Activity
// Monitor calls Memory Used: app memory + wired + compressed, with its memory-pressure level), MemAvailable from
// /proc/meminfo on Linux, os.freemem() elsewhere; disk from statfs on the volume that holds the home directory.
import { execFile } from 'node:child_process'
import { readFile, statfs } from 'node:fs/promises'
import { cpus, freemem, homedir, platform, totalmem } from 'node:os'
import type { MachineReading, MemoryPressure } from '../shared/types.ts'

const SAMPLE_MS = 3_000
const RUN_TIMEOUT_MS = 5_000
// kern.memorystatus_vm_pressure_level, the level Activity Monitor's memory-pressure graph shows
export const DARWIN_PRESSURE: Record<string, MemoryPressure> = { 1: 'normal', 2: 'warn', 4: 'critical' }

/** stdout of a command, or null when it can't run, fails, or times out */
function run(file: string, args: string[]): Promise<string | null> {
  return new Promise((done) => {
    execFile(file, args, { timeout: RUN_TIMEOUT_MS }, (err, stdout) => done(err === null ? stdout : null))
  })
}

interface CpuTimes {
  idle: number
  total: number
}

function cpuTimes(): CpuTimes {
  let idle = 0
  let total = 0
  for (const { times } of cpus()) {
    idle += times.idle
    total += times.user + times.nice + times.sys + times.idle + times.irq
  }
  return { idle, total }
}

// Taken when the server starts, so the first reading already has something to compare with
let lastCpu = cpuTimes()

/** Busy share of all cores together since the last call, 0–100 */
function cpuPercent(): number | null {
  const current = cpuTimes()
  const total = current.total - lastCpu.total
  const idle = current.idle - lastCpu.idle
  lastCpu = current
  return total > 0 ? Math.min(100, Math.max(0, (1 - idle / total) * 100)) : null
}

/** Activity Monitor's Memory Used from vm_stat's output: anonymous pages that can't be purged, wired pages and the
 *  compressor's pages. null when a line is missing (another macOS may name them differently) */
export function darwinMemoryUsed(vmStat: string): number | null {
  const pageSize = Number(vmStat.match(/page size of (\d+) bytes/)?.[1])
  const pages = (name: string) => Number(vmStat.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))?.[1])
  const used = pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor')
  return Number.isFinite(used) && pageSize > 0 ? used * pageSize : null
}

/** Bytes in use from the "total = 8192.00M  used = 6740.00M  free = ..." of sysctl vm.swapusage */
export function parseSwapUsed(swapUsage: string): number | null {
  const match = /used = ([\d.]+)([KMG])/.exec(swapUsage)
  return match === null ? null : Number(match[1]) * 1024 ** ' KMG'.indexOf(match[2])
}

/** Swap in use from /proc/meminfo: SwapTotal minus SwapFree */
export function linuxSwapUsed(meminfo: string): number | null {
  const kb = (name: string) => Number(meminfo.match(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm'))?.[1])
  const used = kb('SwapTotal') - kb('SwapFree')
  return Number.isFinite(used) ? used * 1024 : null
}

/** Memory in use from /proc/meminfo: everything but what the kernel says is available without swapping */
export function linuxMemoryUsed(meminfo: string): number | null {
  const kb = (name: string) => Number(meminfo.match(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm'))?.[1])
  const used = kb('MemTotal') - kb('MemAvailable')
  return Number.isFinite(used) ? used * 1024 : null
}

async function memory(): Promise<MachineReading['memory']> {
  const total = totalmem()
  if (platform() === 'darwin') {
    const [stats, sysctl] = await Promise.all([
      run('/usr/bin/vm_stat', []),
      run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage']),
    ])
    const used = stats === null ? null : darwinMemoryUsed(stats)
    const [level = '', swap = ''] = (sysctl ?? '').split('\n')
    if (used !== null) return { usedBytes: used, totalBytes: total, pressure: DARWIN_PRESSURE[level.trim()] ?? null, swapUsedBytes: parseSwapUsed(swap) }
  }
  if (platform() === 'linux') {
    const meminfo = await readFile('/proc/meminfo', 'utf8').catch(() => '')
    const used = linuxMemoryUsed(meminfo)
    if (used !== null) return { usedBytes: used, totalBytes: total, pressure: null, swapUsedBytes: linuxSwapUsed(meminfo) }
  }
  // os.freemem() on macOS leaves out the cache the system hands back on demand, so it is only the last resort
  return { usedBytes: total - freemem(), totalBytes: total, pressure: null, swapUsedBytes: null }
}

async function disk(): Promise<MachineReading['disk']> {
  try {
    const stats = await statfs(homedir())
    // bavail, not bfree: the blocks reserved for root aren't free for you
    return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize }
  } catch {
    return null
  }
}

async function sample(now: number): Promise<MachineReading> {
  const [memoryReading, diskReading] = await Promise.all([memory(), disk()])
  return { at: now, cpuPercent: cpuPercent(), cores: cpus().length, memory: memoryReading, disk: diskReading }
}

let latest: MachineReading | null = null

/** Within SAMPLE_MS of the last sample the same reading comes back */
export async function readMachine(now = Date.now()): Promise<MachineReading> {
  if (latest === null || now - latest.at >= SAMPLE_MS) latest = await sample(now)
  return latest
}
