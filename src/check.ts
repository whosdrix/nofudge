import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkConfig, checkSnapshots, isConfigPath, isSnapshotPath } from './analyze/config.js'
import { checkSource } from './analyze/source.js'
import { compareTests, type FilePair } from './analyze/tests.js'
import {
  addedLines,
  type Change,
  changes,
  git,
  readAt,
  readHead,
  removedLines,
  repoRoot,
  resolveBase,
} from './git.js'
import { isTestPath, langOf, parseFile } from './lang/index.js'
import type { CheckResult, Finding, ParsedFile } from './types.js'

export interface CheckOptions {
  cwd: string
  base?: string
  head?: string
  ignoreRules?: string[]
}

export interface Checked extends CheckResult {
  root: string
  parsed: Map<string, { old: ParsedFile | null; neu: ParsedFile | null }>
}

interface IgnoreEntry {
  rule?: string
  file?: string
  test?: string
  reason?: string
}

function loadConfig(root: string): { ignore: IgnoreEntry[]; exclude: string[] } {
  const p = join(root, '.nofudge.json')
  if (!existsSync(p)) return { ignore: [], exclude: [] }
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as {
      ignore?: IgnoreEntry[]
      exclude?: string[]
    }
    return {
      ignore: Array.isArray(raw.ignore) ? raw.ignore : [],
      exclude: Array.isArray(raw.exclude) ? raw.exclude.map((e) => e.replace(/^\.\//, '')) : [],
    }
  } catch {
    throw new Error('.nofudge.json is not valid JSON')
  }
}

const IGNORE_RE =
  /nofudge-ignore(?:\s+([a-z][\w-]*(?:\s*,\s*[a-z][\w-]*)*))?\s*(?::\s*(.*?))?\s*(?:\*\/|-->)?\s*$/

function inlineIgnore(f: Finding, parsed: Checked['parsed']): string | null {
  const p = parsed.get(f.file)
  const src = p?.neu?.source ?? null
  if (!src?.includes('nofudge-ignore')) return null
  const lines = src.split('\n')
  const unit = p?.neu?.units.find((u) => u.name === (f.target?.newName ?? f.test))
  for (let i = 0; i < lines.length; i++) {
    const m = IGNORE_RE.exec(lines[i] as string)
    if (!m) continue
    const rules = m[1]?.split(/\s*,\s*/) ?? null
    if (rules && !rules.includes(f.rule)) continue
    const n = i + 1
    const near = n === f.line || n === f.line - 1
    const inUnit = unit ? n >= unit.line - 1 && n <= unit.endLine : false
    if (near || inUnit || rules) return m[2]?.trim() || 'marked with nofudge-ignore'
  }
  return null
}

export async function check(opts: CheckOptions): Promise<Checked> {
  const root = repoRoot(opts.cwd)
  const base = resolveBase(root, opts.base)
  const config = loadConfig(root)
  const changed = changes(root, base.sha, opts.head).filter(
    (c) => !config.exclude.some((e) => c.path.startsWith(e) || c.oldPath.startsWith(e)),
  )
  const parsed: Checked['parsed'] = new Map()
  const pairs: FilePair[] = []
  const findings: Finding[] = []
  const sources: { change: Change; old: string | null; neu: string | null }[] = []

  for (const c of changed) {
    const oldText = c.status === 'A' ? null : readAt(root, base.sha, c.oldPath)
    const newText = c.status === 'D' ? null : readHead(root, c.path, opts.head)
    if (isSnapshotPath(c.path)) continue
    if (isConfigPath(c.path)) {
      const added =
        oldText === null ? lines(newText) : addedLines(root, base.sha, c.path, opts.head)
      const removed = oldText === null ? [] : removedLines(root, base.sha, c.path, opts.head)
      findings.push(...checkConfig({ path: c.path, old: oldText, neu: newText, added, removed }))
      if (!c.path.endsWith('conftest.py')) continue
    }
    const lang = langOf(c.path)
    if (!lang) continue
    const isTest = isTestPath(c.oldPath, oldText) || isTestPath(c.path, newText)
    if (isTest) {
      const old = oldText !== null ? await parseFile(c.oldPath, oldText) : null
      const neu = newText !== null ? await parseFile(c.path, newText) : null
      parsed.set(c.path, { old, neu })
      pairs.push({ path: c.path, oldPath: c.oldPath, old, neu })
    }
    if (!isTest || lang === 'rust') sources.push({ change: c, old: oldText, neu: newText })
  }

  const compared = compareTests(pairs)
  findings.push(...compared.findings)
  findings.push(...checkSnapshots(changed))

  const testNames = new Set(pairs.flatMap((p) => p.old?.units.map((u) => u.title) ?? []))
  const removedDefs = removedDefinitions(root, base.sha, sources, opts.head)
  for (const n of testNames) removedDefs.delete(n)
  if (removedDefs.size) {
    for (const f of findings) {
      if (f.rule !== 'test-deleted' && f.rule !== 'cases-removed') continue
      const pair = pairs.find((p) => p.path === f.file)
      const unit = pair?.old?.units.find((u) => u.name === (f.target?.oldName ?? f.test))
      const text = unit?.text ?? (f.target?.kind === 'file' ? (pair?.old?.source ?? '') : '')
      const gone = [
        ...new Set([...text.matchAll(/([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1] as string)),
      ].filter((n) => removedDefs.has(n))
      if (gone.length) {
        f.severity = 'suspect'
        f.message += `, but the code it tested (${gone.slice(0, 2).join(', ')}) was removed in the same change`
      }
    }
  }

  const testUnits = pairs.flatMap((p) => p.neu?.units ?? [])
  const known = new Set(pairs.map((p) => p.path))
  for (const path of relatedTests(
    root,
    sources.map((s) => s.change.path),
    known,
    opts.head,
  )) {
    const text = readHead(root, path, opts.head)
    const parsedTest = text ? await parseFile(path, text) : null
    if (parsedTest) testUnits.push(...parsedTest.units)
  }
  for (const s of sources) {
    if (s.neu === null) continue
    const added =
      s.old === null ? lines(s.neu) : addedLines(root, base.sha, s.change.path, opts.head)
    const units = parsed.get(s.change.path)?.neu?.units ?? []
    const ranges = units.map((u) => [u.line, u.endLine] as [number, number])
    findings.push(...checkSource(s.change.path, added, testUnits, ranges))
  }

  for (const f of findings) {
    const inline = inlineIgnore(f, parsed)
    if (inline) {
      f.ignored = inline
      continue
    }
    const entry = config.ignore.find(
      (e) =>
        (!e.rule || e.rule === f.rule) &&
        (!e.file || f.file.startsWith(e.file)) &&
        (!e.test || f.test === e.test),
    )
    if (entry) f.ignored = entry.reason || 'listed in .nofudge.json'
    else if (opts.ignoreRules?.includes(f.rule)) f.ignored = 'ignored with --ignore'
  }

  findings.sort((a, b) =>
    a.severity === b.severity
      ? a.file.localeCompare(b.file) || a.line - b.line
      : a.severity === 'fudge'
        ? -1
        : 1,
  )
  return {
    root,
    parsed,
    base,
    head: opts.head ?? 'working tree',
    files: pairs.length,
    tests: compared.tests,
    findings,
  }
}

/** Unchanged test files that probably cover the changed source files, found by name. */
function relatedTests(
  root: string,
  sourcePaths: string[],
  skip: Set<string>,
  head?: string,
): string[] {
  if (!sourcePaths.length) return []
  const all = (head ? git(root, ['ls-tree', '-r', '--name-only', head]) : git(root, ['ls-files']))
    .split('\n')
    .filter(Boolean)
  const out = new Set<string>()
  for (const src of sourcePaths) {
    const lang = langOf(src)
    const base = (src.split('/').pop() ?? '').replace(/\.[^.]+$/, '').toLowerCase()
    const dir = src.includes('/') ? src.slice(0, src.lastIndexOf('/')) : ''
    if (!lang || base.length < 2) continue
    for (const f of all) {
      if (skip.has(f) || out.size >= 25 || langOf(f) !== lang || !isTestPath(f)) continue
      const fb = (f.split('/').pop() ?? '').toLowerCase()
      const fdir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''
      if (fb.includes(base) || (lang === 'go' && fdir === dir)) out.add(f)
    }
  }
  return [...out]
}

const DEF = (name: string) =>
  new RegExp(
    `(function\\*?\\s+${name}\\b|(const|let|var)\\s+${name}\\s*[=:]|\\bdef\\s+${name}\\s*\\(|\\bfunc\\s+(\\([^)]*\\)\\s*)?${name}\\s*[[(]|\\bfn\\s+${name}\\s*[<(]|\\bclass\\s+${name}\\b|^\\s*(async\\s+)?${name}\\s*\\([^)]*\\)\\s*\\{)`,
    'm',
  )

/** Names whose definition was deleted from production code and not added back anywhere. */
function removedDefinitions(
  root: string,
  base: string,
  sources: { change: Change; old: string | null; neu: string | null }[],
  head?: string,
): Set<string> {
  const out = new Set<string>()
  const candidates = new Set<string>()
  for (const s of sources) {
    if (s.old === null) continue
    const removed =
      s.neu === null ? s.old.split('\n') : removedLines(root, base, s.change.oldPath, head)
    for (const l of removed) {
      const m =
        /(?:function\*?\s+|(?:const|let|var)\s+|\bdef\s+|\bfunc\s+(?:\([^)]*\)\s*)?|\bfn\s+|\bclass\s+)([A-Za-z_]\w*)/.exec(
          l,
        )
      if (m?.[1]) candidates.add(m[1])
    }
  }
  const after = sources.map((s) => s.neu ?? '').join('\n')
  for (const name of candidates) if (!DEF(name).test(after)) out.add(name)
  return out
}

function lines(text: string | null): { line: number; text: string }[] {
  return (text ?? '').split('\n').map((t, i) => ({ line: i + 1, text: t }))
}
