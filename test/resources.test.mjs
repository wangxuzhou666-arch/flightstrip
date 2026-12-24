// The parsers behind the machine readings: Activity Monitor's Memory Used from vm_stat, used memory from /proc/meminfo.
// The TypeScript is loaded through tsx, so this runs on every Node the package supports.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tsImport } from 'tsx/esm/api'

const { darwinMemoryUsed, linuxMemoryUsed } = await tsImport('../server/resources.ts', import.meta.url)

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    27503.
Pages active:                                 312049.
Pages inactive:                               261849.
Pages wired down:                             284314.
Pages purgeable:                                1696.
File-backed pages:                            154220.
Anonymous pages:                              469186.
Pages occupied by compressor:                  75946.
`

test('memory used: Activity Monitor\'s sum on macOS, total minus available on Linux, null when a line is missing', () => {
  assert.equal(darwinMemoryUsed(VM_STAT), (469186 - 1696 + 284314 + 75946) * 16384)
  assert.equal(darwinMemoryUsed(VM_STAT.replace(/^Pages wired down.*$/m, '')), null)
  assert.equal(linuxMemoryUsed('MemTotal:       16384000 kB\nMemFree:          100000 kB\nMemAvailable:    4096000 kB\n'), (16384000 - 4096000) * 1024)
  assert.equal(linuxMemoryUsed('MemTotal:       16384000 kB\n'), null)
})
