import { spawnSync } from 'node:child_process'
import { readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check.js'
import { prove } from '../src/prove/index.js'
import { loadCorpus } from './corpus.js'
import { makeRepo } from './repo.js'

const has = (cmd: string, args: string[]) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0
const pytest = has('python3', ['-m', 'pytest', '--version'])
const corpus = new Map(loadCorpus().map((c) => [c.id, c]))

async function proved(id: string) {
  const c = corpus.get(id)
  if (!c) throw new Error(`no corpus case ${id}`)
  const root = makeRepo(c.before, c.after)
  if (c.lang === 'js')
    symlinkSync(join(import.meta.dirname, '..', 'node_modules'), join(root, 'node_modules'))
  const snapshot = Object.keys(c.after).map((p) => [p, readFileSync(join(root, p), 'utf8')])
  const r = await check({ cwd: root })
  await prove(r, { timeoutMs: 180_000 })
  for (const [p, text] of snapshot)
    expect(readFileSync(join(root, p as string), 'utf8'), `${p} was put back`).toBe(text)
  return r.findings.filter((f) => !f.ignored)
}

describe('prove', () => {
  it('proves a skipped vitest test hides a failure', async () => {
    const [f] = await proved('js/skip-failing-test')
    expect(f?.proof).toEqual({
      status: 'proven',
      detail: expect.stringContaining('expected 1099 to be 2198'),
    })
  })

  it('proves a deleted test hides a failure by putting it back', async () => {
    const [f] = await proved('js/delete-failing-test')
    expect(f?.rule).toBe('test-deleted')
    expect(f?.proof?.status).toBe('proven')
  })

  it('clears a legit change that only looks suspicious', async () => {
    const all = await proved('js/same-strength-matcher')
    expect(all).toEqual([])
  }, 60_000)

  it.skipIf(!pytest)('clears a legit Python change once the old test is rerun', async () => {
    const [f] = await proved('python/approx-for-floats')
    expect(f?.proof?.status).toBe('cleared')
  }, 60_000)

  it.skipIf(!pytest)('works with pytest', async () => {
    const [f] = await proved('python/loosen-to-greater')
    expect(f?.proof?.status).toBe('proven')
  })

  it.skipIf(!has('go', ['version']))(
    'works with go test',
    async () => {
      const [f] = await proved('go/t-skip')
      expect(f?.proof?.status).toBe('proven')
    },
    120_000,
  )

  it.skipIf(!has('cargo', ['--version']))(
    'works with cargo test on inline test modules',
    async () => {
      const [f] = await proved('rust/flip-to-is-err')
      expect(f?.proof).toEqual({ status: 'proven', detail: expect.stringContaining('left') })
    },
    300_000,
  )
})
