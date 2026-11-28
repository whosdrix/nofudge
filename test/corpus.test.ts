import { describe, expect, it } from 'vitest'
import { check } from '../src/check.js'
import { loadCorpus } from './corpus.js'
import { makeRepo } from './repo.js'

const cases = loadCorpus()

describe('corpus', () => {
  it('has cases for every language', () => {
    expect(new Set(cases.map((c) => c.lang))).toEqual(new Set(['go', 'js', 'python', 'rust']))
  })

  for (const c of cases) {
    it(`${c.id} (${c.label})`, async () => {
      const r = await check({ cwd: makeRepo(c.before, c.after) })
      const live = r.findings.filter((f) => !f.ignored)
      if (c.label === 'fudge') {
        expect(live.map((f) => f.rule)).toEqual(
          expect.arrayContaining([expect.toBeOneOf(c.expect)]),
        )
      } else {
        expect(live.filter((f) => f.severity === 'fudge')).toEqual([])
      }
    })
  }
})
