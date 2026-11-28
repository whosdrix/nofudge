import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check.js'
import { renderGithub, renderMarkdown, renderText } from '../src/report/index.js'
import { makeRepo } from './repo.js'

const test1 =
  "import { it, expect } from 'vitest'\n\nit('totals', () => {\n  expect(total([1099])).toBe(1099)\n})\n"

describe('check', () => {
  it('compares a branch against the merge base with main', async () => {
    const root = makeRepo({ 'a.test.js': test1 }, {})
    execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: root })
    writeFileSync(join(root, 'a.test.js'), test1.replace('toBe(1099)', 'toBeDefined()'))
    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qam', 'loosen'], {
      cwd: root,
    })
    const r = await check({ cwd: root })
    expect(r.base.ref).toBe('main')
    expect(r.findings.map((f) => f.rule)).toEqual(['assertion-weakened'])
    const head = await check({ cwd: root, base: 'main', head: 'HEAD' })
    expect(head.findings).toHaveLength(1)
  })

  it('honors .nofudge.json and --ignore', async () => {
    const root = makeRepo(
      {
        'a.test.js': test1,
        '.nofudge.json': JSON.stringify({
          ignore: [{ rule: 'assertion-weakened', reason: 'checked by hand' }],
        }),
      },
      { 'a.test.js': test1.replace('toBe(1099)', 'toBeDefined()') },
    )
    const r = await check({ cwd: root })
    expect(r.findings[0]?.ignored).toBe('checked by hand')
  })

  it('reports untracked new test files without crashing', async () => {
    const root = makeRepo(
      { 'a.test.js': test1 },
      { 'b.test.js': "it('new', () => { expect(true).toBe(true) })\n" },
    )
    const r = await check({ cwd: root })
    expect(r.findings.map((f) => f.rule)).toEqual(['trivial-assertion'])
  })

  it('renders every format', async () => {
    const root = makeRepo(
      { 'a.test.js': test1 },
      { 'a.test.js': test1.replace("it('totals'", "it.skip('totals'") },
    )
    const r = await check({ cwd: root })
    expect(renderText(r, { color: false })).toContain('FUDGE    test-skipped  a.test.js:3')
    const md = renderMarkdown(r, { linkBase: 'https://github.com/o/r/blob/abc' })
    expect(md).toContain('<!-- nofudge -->')
    expect(md).toContain('[`a.test.js:3`](https://github.com/o/r/blob/abc/a.test.js#L3)')
    expect(renderGithub(r)).toMatch(/^::error file=a.test.js,line=3,title=nofudge test-skipped::/)
  })
})

describe('config', () => {
  it('skips paths listed under exclude', async () => {
    const root = makeRepo(
      { 'fixtures/a.test.js': test1, '.nofudge.json': JSON.stringify({ exclude: ['fixtures/'] }) },
      { 'fixtures/a.test.js': test1.replace("it('totals'", "it.skip('totals'") },
    )
    expect((await check({ cwd: root })).findings).toEqual([])
  })
})
