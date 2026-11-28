import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { claudeStopHook } from '../src/hook.js'
import { initClaude, initGithub } from '../src/init.js'
import { makeRepo } from './repo.js'

const opts = { prove: false, strict: false, timeoutMs: 60_000 }
const before = { 'a.test.js': "it('adds', () => {\n  expect(add(1, 2)).toBe(3)\n})\n" }
const skipped = { 'a.test.js': "it.skip('adds', () => {\n  expect(add(1, 2)).toBe(3)\n})\n" }

describe('claude stop hook', () => {
  it('stays quiet on a clean diff', async () => {
    const root = makeRepo(before, {})
    expect(await claudeStopHook(JSON.stringify({ cwd: root, session_id: 's1' }), opts)).toEqual({
      stdout: '',
      code: 0,
    })
  })

  it('blocks once with a message for the agent, then only warns', async () => {
    const root = makeRepo(before, skipped)
    const input = { cwd: root, session_id: 's2', stop_hook_active: false }
    const first = await claudeStopHook(JSON.stringify(input), opts)
    const out = JSON.parse(first.stdout) as { decision: string; reason: string }
    expect(out.decision).toBe('block')
    expect(out.reason).toContain('test-skipped a.test.js:1')
    expect(out.reason).toContain('nofudge-ignore')

    const again = JSON.parse(
      (await claudeStopHook(JSON.stringify({ ...input, stop_hook_active: true }), opts)).stdout,
    )
    expect(again).toEqual({
      systemMessage: expect.stringContaining('1 test fudge still in the diff'),
    })

    const later = JSON.parse((await claudeStopHook(JSON.stringify(input), opts)).stdout)
    expect(later.decision).toBeUndefined()
  })

  it('lets an ignored change through', async () => {
    const root = makeRepo(before, {
      'a.test.js': `// nofudge-ignore: needs the staging DB\n${skipped['a.test.js']}`,
    })
    expect(
      (await claudeStopHook(JSON.stringify({ cwd: root, session_id: 's3' }), opts)).stdout,
    ).toBe('')
  })
})

describe('init', () => {
  it('adds the Stop hook once and keeps other settings', () => {
    const root = makeRepo({ 'README.md': 'x' }, {})
    writeFileSync(join(root, '.claude.json'), '')
    const settings = join(root, '.claude', 'settings.json')
    expect(initClaude(root, { user: false, prove: false }).changed).toBe(true)
    const s = JSON.parse(readFileSync(settings, 'utf8'))
    s.permissions = { allow: ['Bash(npm test)'] }
    writeFileSync(settings, JSON.stringify(s))
    expect(initClaude(root, { user: false, prove: false }).changed).toBe(false)
    expect(initClaude(root, { user: false, prove: true }).changed).toBe(true)
    const after = JSON.parse(readFileSync(settings, 'utf8'))
    expect(after.permissions.allow).toEqual(['Bash(npm test)'])
    expect(after.hooks.Stop).toEqual([
      { hooks: [expect.objectContaining({ command: 'npx --yes nofudge hook claude --prove' })] },
    ])
  })

  it('writes a workflow', () => {
    const root = mkdtempSync(join(tmpdir(), 'nofudge-init-'))
    const r = initGithub(root, { prove: false })
    expect(existsSync(r.path)).toBe(true)
    expect(readFileSync(r.path, 'utf8')).toContain('uses: whosdrix/nofudge@v0')
    expect(initGithub(root, { prove: false }).changed).toBe(false)
  })
})
