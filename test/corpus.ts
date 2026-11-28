import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Files } from './repo.js'

export interface CorpusCase {
  id: string
  lang: string
  label: 'fudge' | 'legit'
  expect: string[]
  note: string
  source?: string
  before: Files
  after: Files
}

export const CORPUS_DIR = join(import.meta.dirname, '..', 'corpus')

function readTree(dir: string): Files {
  const out: Files = {}
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name)
      if (statSync(full).isDirectory()) walk(full)
      else out[relative(dir, full)] = readFileSync(full, 'utf8')
    }
  }
  try {
    walk(dir)
  } catch {}
  return out
}

export function loadCorpus(): CorpusCase[] {
  const out: CorpusCase[] = []
  for (const lang of readdirSync(CORPUS_DIR)
    .filter((d) => statSync(join(CORPUS_DIR, d)).isDirectory())
    .sort()) {
    for (const slug of readdirSync(join(CORPUS_DIR, lang)).sort()) {
      const dir = join(CORPUS_DIR, lang, slug)
      const meta = JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')) as Omit<
        CorpusCase,
        'id' | 'lang' | 'before' | 'after'
      >
      out.push({
        id: `${lang}/${slug}`,
        lang,
        ...meta,
        before: readTree(join(dir, 'before')),
        after: readTree(join(dir, 'after')),
      })
    }
  }
  return out
}
