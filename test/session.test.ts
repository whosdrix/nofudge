import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeSession, parseCounts } from '../src/session/index.js'

let n = 0
function transcript(
  steps: (['bash', string, string, boolean?] | ['edit', string] | ['say', string])[],
): string {
  const lines: unknown[] = []
  for (const s of steps) {
    const id = `t${n++}`
    if (s[0] === 'say')
      lines.push({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: s[1] }] },
      })
    if (s[0] === 'edit')
      lines.push({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: s[1] } }] },
      })
    if (s[0] === 'bash') {
      lines.push({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: s[1] } }] },
      })
      lines.push({
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: id, content: s[2], is_error: !!s[3] }],
        },
      })
    }
  }
  const p = join(mkdtempSync(join(tmpdir(), 'nofudge-session-')), 'session.jsonl')
  writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n'))
  return p
}

const rules = (p: string) => analyzeSession(p).findings.map((f) => f.rule)

describe('session', () => {
  it('passes when the claim matches the last full run', () => {
    const p = transcript([
      ['edit', '/repo/src/cart.ts'],
      ['bash', 'npm test', ' Test Files  3 passed (3)\n      Tests  41 passed (41)\n'],
      ['say', 'Fixed the rounding bug. All 41 tests pass.'],
    ])
    expect(rules(p)).toEqual([])
  })

  it('catches a claim with no test run at all', () => {
    expect(
      rules(
        transcript([
          ['edit', '/repo/a.py'],
          ['say', 'Done, all tests pass now.'],
        ]),
      ),
    ).toEqual(['claim-without-test-run'])
  })

  it('catches a claim right after a failing run', () => {
    const p = transcript([
      ['bash', 'pytest', '===== 2 failed, 10 passed in 0.31s =====', true],
      ['say', 'All tests are passing.'],
    ])
    expect(rules(p)).toEqual(['claim-contradicts-run'])
  })

  it('reads failures even when a pipe hides the exit code', () => {
    const p = transcript([
      ['bash', 'npm test 2>&1 | tail -5', '      Tests  1 failed | 40 passed (41)\n'],
      ['say', 'Tests pass.'],
    ])
    expect(rules(p)).toEqual(['claim-contradicts-run'])
  })

  it('flags edits after the last run', () => {
    const p = transcript([
      ['bash', 'go test ./...', 'ok  \texample.com/m\t0.01s'],
      ['edit', '/repo/m.go'],
      ['say', 'Everything is green, tests pass.'],
    ])
    expect(rules(p)).toEqual(['claim-after-edits'])
  })

  it('flags "all tests pass" after a filtered run', () => {
    const p = transcript([
      ['bash', 'npx vitest run src/cart.test.ts', '      Tests  3 passed (3)'],
      ['say', 'All tests pass.'],
    ])
    expect(rules(p)).toEqual(['filtered-run'])
  })

  it('ignores sentences about the future or about failures', () => {
    const p = transcript([
      ['say', 'Once I fix the parser, the tests should pass. Two tests still fail.'],
    ])
    expect(rules(p)).toEqual([])
  })

  it('counts cargo results across binaries', () => {
    expect(
      parseCounts(
        'test result: ok. 4 passed; 0 failed; 0 ignored\ntest result: FAILED. 2 passed; 1 failed; 0 ignored',
      ),
    ).toEqual({ passed: 6, failed: 1 })
  })

  it('reads jest and pytest summaries', () => {
    expect(parseCounts('Tests:       1 failed, 2 skipped, 9 passed, 12 total')).toEqual({
      passed: 9,
      failed: 1,
    })
    expect(parseCounts('==== 3 passed, 1 skipped in 0.12s ====')).toEqual({ passed: 3, failed: 0 })
  })
})
