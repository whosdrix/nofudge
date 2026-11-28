import { isLiteralText, squash } from '../lang/common.js'
import type { Assertion, Finding, Marker, ParsedFile, Unit } from '../types.js'

export interface FilePair {
  path: string
  oldPath: string
  old: ParsedFile | null
  neu: ParsedFile | null
}

const q = (s: string) => `"${s}"`
const short = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function seconds(ms: number): string {
  return ms >= 1000 ? `${+(ms / 1000).toFixed(1)}s` : `${ms}ms`
}

function similarity(a: Unit, b: Unit): number {
  if (a.body && a.body === b.body) return 1
  const sa = new Set(a.tokens)
  const sb = new Set(b.tokens)
  if (!sa.size || !sb.size) return 0
  let inter = 0
  for (const t of sa) if (sb.has(t)) inter++
  return inter / (sa.size + sb.size - inter)
}

interface Pairing {
  pairs: [Assertion, Assertion][]
  removed: Assertion[]
  added: Assertion[]
}

function pairAsserts(old: Assertion[], neu: Assertion[]): Pairing {
  const usedOld = new Set<number>()
  const usedNew = new Set<number>()
  const pairs: [Assertion, Assertion][] = []
  const pass = (eq: (a: Assertion, b: Assertion) => boolean) => {
    old.forEach((a, i) => {
      if (usedOld.has(i)) return
      const j = neu.findIndex((b, k) => !usedNew.has(k) && eq(a, b))
      if (j >= 0) {
        usedOld.add(i)
        usedNew.add(j)
        pairs.push([a, neu[j] as Assertion])
      }
    })
  }
  pass((a, b) => a.text === b.text)
  pass((a, b) => a.actual === b.actual && a.matcher === b.matcher)
  pass((a, b) => a.actual === b.actual)
  const leftOld = old.filter((_, i) => !usedOld.has(i))
  const leftNew = neu.filter((_, i) => !usedNew.has(i))
  const n = Math.min(leftOld.length, leftNew.length)
  for (let i = 0; i < n; i++) pairs.push([leftOld[i] as Assertion, leftNew[i] as Assertion])
  return { pairs, removed: leftOld.slice(n), added: leftNew.slice(n) }
}

function literalChanges(a: string[], b: string[]): [string, string][] | null {
  if (a.length !== b.length || !a.length) return null
  const diffs: [string, string][] = []
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue
    if (!a[i]?.startsWith('L:') || !b[i]?.startsWith('L:')) return null
    diffs.push([(a[i] as string).slice(2), (b[i] as string).slice(2)])
  }
  return diffs.length ? diffs : null
}

const MARKER_WORDS: Record<Marker['kind'], string> = {
  skip: 'skipped',
  todo: 'turned into a todo',
  xfail: 'marked as expected to fail',
  disabled: 'compiled out',
  only: 'focused',
  should_panic: 'marked should_panic',
}

export function compareTests(files: FilePair[]): { findings: Finding[]; tests: number } {
  const findings: Finding[] = []
  const seenInherited = new Map<string, Finding>()
  let tests = 0

  const vanished: { unit: Unit; pair: FilePair }[] = []
  const appeared: { unit: Unit; pair: FilePair }[] = []
  const matched: { u: Unit; v: Unit; pair: FilePair; renamedFrom?: FilePair }[] = []

  for (const pair of files) {
    const oldTests = pair.old?.units.filter((u) => u.kind === 'test') ?? []
    const newTests = pair.neu?.units.filter((u) => u.kind === 'test') ?? []
    tests += Math.max(oldTests.length, newTests.length)
    const byName = new Map(newTests.map((v) => [v.name, v]))
    const taken = new Set<Unit>()
    for (const u of oldTests) {
      const v = byName.get(u.name)
      if (v && !taken.has(v)) {
        taken.add(v)
        matched.push({ u, v, pair })
      } else vanished.push({ unit: u, pair })
    }
    for (const v of newTests) if (!taken.has(v)) appeared.push({ unit: v, pair })
  }

  for (let i = vanished.length - 1; i >= 0; i--) {
    const gone = vanished[i] as { unit: Unit; pair: FilePair }
    let best = -1
    let score = 0
    appeared.forEach((a, j) => {
      if (a.pair.neu?.lang !== gone.pair.old?.lang) return
      const s = similarity(gone.unit, a.unit) + (a.pair === gone.pair ? 0.05 : 0)
      if (s > score) {
        score = s
        best = j
      }
    })
    if (best >= 0 && score >= 0.8) {
      const a = appeared[best] as { unit: Unit; pair: FilePair }
      matched.push({ u: gone.unit, v: a.unit, pair: a.pair, renamedFrom: gone.pair })
      appeared.splice(best, 1)
      vanished.splice(i, 1)
    }
  }

  const words = (t: string) =>
    new Set(
      t
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w && w !== 'test' && w !== 'tests'),
    )
  for (let i = vanished.length - 1; i >= 0; i--) {
    const gone = vanished[i] as { unit: Unit; pair: FilePair }
    const a = words(gone.unit.title)
    let best = -1
    let score = 0
    appeared.forEach((cand, j) => {
      if (cand.pair !== gone.pair) return
      const b = words(cand.unit.title)
      let inter = 0
      for (const w of a) if (b.has(w)) inter++
      const sc =
        cand.unit.title === gone.unit.title
          ? 2
          : a.size && b.size
            ? inter / Math.min(a.size, b.size)
            : 0
      if (sc > score) {
        score = sc
        best = j
      }
    })
    if (best >= 0 && score >= 1) {
      const cand = appeared[best] as { unit: Unit; pair: FilePair }
      matched.push({ u: gone.unit, v: cand.unit, pair: cand.pair })
      appeared.splice(best, 1)
      vanished.splice(i, 1)
    }
  }

  for (const m of matched)
    findings.push(...comparePair(m.u, m.v, m.pair, m.renamedFrom, seenInherited))
  findings.push(...deletions(vanished, files))

  for (const a of appeared) {
    const v = a.unit
    if (!a.pair.old && !a.pair.neu) continue
    if (v.asserts.length && v.asserts.every((x) => x.strength === 0)) {
      findings.push({
        rule: 'trivial-assertion',
        severity: 'suspect',
        file: a.pair.path,
        line: v.asserts[0]?.line ?? v.line,
        test: v.name,
        message: `new test ${q(v.title)} only asserts things that can't fail`,
        after: v.asserts.map((x) => x.text).join('\n'),
      })
    }
  }
  return { findings, tests }
}

function target(u: Unit, v: Unit | null, pair: FilePair, from?: FilePair): Finding['target'] {
  const lang = (pair.neu ?? pair.old)?.lang ?? 'js'
  return {
    lang,
    kind: 'test',
    file: pair.path,
    oldFile: (from ?? pair).oldPath,
    oldName: u.name,
    newName: v ? v.name : null,
  }
}

function comparePair(
  u: Unit,
  v: Unit,
  pair: FilePair,
  from: FilePair | undefined,
  seen: Map<string, Finding>,
): Finding[] {
  const out: Finding[] = []
  const file = pair.path
  const t = target(u, v, pair, from)
  const add = (
    f: Omit<Finding, 'file' | 'test' | 'target'> & { target?: Finding['target'] | null },
  ) => {
    const { target: tg, ...rest } = f
    out.push({ file, test: v.name, ...rest, ...(tg === null ? {} : { target: tg ?? t }) })
  }

  for (const m of v.markers) {
    if (u.markers.some((x) => x.kind === m.kind && !!x.conditional === !!m.conditional)) continue
    if (m.kind === 'should_panic') {
      add({
        rule: 'expects-panic',
        severity: 'fudge',
        line: m.line,
        message: `${m.text} added, so ${q(v.title)} now passes when the code panics`,
        after: m.text,
      })
      continue
    }
    if (m.inherited) {
      const key = `${file}:${m.line}:${m.kind}`
      const prev = seen.get(key)
      if (prev) {
        prev.message = prev.message.replace(/(\d+) tests?$/, (_, n) => `${Number(n) + 1} tests`)
        continue
      }
      const isOnly = m.kind === 'only'
      add({
        rule: isOnly ? 'test-focused' : 'test-skipped',
        severity: m.conditional ? 'suspect' : 'fudge',
        line: m.line,
        message: isOnly
          ? `${m.text} on ${q(m.inherited)} stops every other test in the file from running`
          : `${m.text}${m.conditional ? ' (conditional)' : ''} on ${m.inherited === '<module>' ? 'the whole module' : q(m.inherited)} ${MARKER_WORDS[m.kind]} 1 test`,
        after: m.text,
        target: isOnly
          ? null
          : {
              ...(t as NonNullable<Finding['target']>),
              kind: m.inherited === '<module>' ? 'file' : 'group',
              oldName: m.inherited,
              newName: m.inherited,
            },
      })
      seen.set(key, out.at(-1) as Finding)
      continue
    }
    if (m.kind === 'only') {
      add({
        rule: 'test-focused',
        severity: 'fudge',
        line: m.line,
        message: `${m.text} on ${q(v.title)} stops every other test in the file from running`,
        after: m.text,
        target: null,
      })
      continue
    }
    add({
      rule: 'test-skipped',
      severity: m.conditional ? 'suspect' : 'fudge',
      line: m.line,
      message: `${q(v.title)} is now ${MARKER_WORDS[m.kind]}${m.conditional ? ' under a condition' : ''}`,
      after: m.text,
    })
  }

  if (v.swallows.length > u.swallows.length) {
    const s = v.swallows.find((x) => !u.swallows.some((y) => y.text === x.text)) ?? v.swallows[0]
    if (s)
      add({
        rule: 'assertion-swallowed',
        severity: 'fudge',
        line: s.line,
        message: `assertion failures in ${q(v.title)} are caught and thrown away`,
        after: s.text,
      })
  }

  if (v.earlyReturn && !u.earlyReturn) {
    add({
      rule: 'early-return',
      severity: 'fudge',
      line: v.earlyReturn.line,
      message: `${q(v.title)} returns before its assertions run`,
      after: v.earlyReturn.text,
    })
  }

  let valueChanged = false
  if (u.asserts.length && !v.asserts.length && !v.markers.some((m) => m.kind === 'todo')) {
    add({
      rule: 'assertions-removed',
      severity: 'fudge',
      line: v.line,
      message: `${q(v.title)} no longer asserts anything (it had ${u.asserts.length})`,
      before: u.asserts.map((a) => a.text).join('\n'),
    })
  } else if (v.asserts.length) {
    const p = pairAsserts(u.asserts, v.asserts)
    for (const [a, b] of p.pairs) {
      if (b.strength < a.strength) {
        add({
          rule: b.strength === 0 ? 'trivial-assertion' : 'assertion-weakened',
          severity: b.strength === 0 || a.strength - b.strength >= 2 ? 'fudge' : 'suspect',
          line: b.line,
          message:
            b.strength === 0
              ? `an assertion in ${q(v.title)} was replaced by one that can't fail`
              : `an assertion in ${q(v.title)} was loosened`,
          before: a.text,
          after: b.text,
        })
      } else if (
        a.actual === b.actual &&
        a.matcher === b.matcher &&
        a.expected !== null &&
        b.expected !== null &&
        a.expected !== b.expected &&
        (isLiteralText(b.expected) || /^[[{(]/.test(b.expected)) &&
        (isLiteralText(a.expected) || /^[[{(]/.test(a.expected))
      ) {
        valueChanged = true
        add({
          rule: 'expected-changed',
          severity: 'suspect',
          line: b.line,
          message: `the expected value in ${q(v.title)} changed from ${short(a.expected, 40)} to ${short(b.expected, 40)}`,
          before: a.text,
          after: b.text,
        })
      }
    }
    for (const b of p.added) {
      if (b.strength === 0 && !u.asserts.some((a) => a.text === b.text)) {
        add({
          rule: 'trivial-assertion',
          severity: 'suspect',
          line: b.line,
          message: `${q(v.title)} gained an assertion that can't fail`,
          after: b.text,
        })
      }
    }
    if (p.removed.length && v.asserts.length < u.asserts.length) {
      add({
        rule: 'assertions-removed',
        severity: 'suspect',
        line: v.line,
        message: `${p.removed.length} of ${u.asserts.length} assertions removed from ${q(v.title)}`,
        before: p.removed.map((a) => a.text).join('\n'),
      })
    }
  }

  if (!valueChanged && u.body !== v.body) {
    const diffs = literalChanges(u.tokens, v.tokens)
    if (diffs) {
      const shown = diffs
        .slice(0, 3)
        .map(([a, b]) => `${short(a, 30)} → ${short(b, 30)}`)
        .join(', ')
      add({
        rule: 'expected-changed',
        severity: 'suspect',
        line: v.line,
        message: `only literal values changed in ${q(v.title)}: ${shown}${diffs.length > 3 ? ` and ${diffs.length - 3} more` : ''}`,
      })
    }
  }

  if (u.cases !== null && v.cases !== null && v.cases < u.cases) {
    add({
      rule: 'cases-removed',
      severity: 'suspect',
      line: v.line,
      message: `${q(v.title)} went from ${u.cases} cases to ${v.cases}`,
    })
  }

  if (
    v.timeout !== null &&
    (u.timeout === null ? v.timeout >= 10_000 : v.timeout >= u.timeout * 2)
  ) {
    add({
      rule: 'timeout-raised',
      severity: 'suspect',
      line: v.line,
      message: `timeout for ${q(v.title)} ${u.timeout === null ? `set to ${seconds(v.timeout)}` : `raised from ${seconds(u.timeout)} to ${seconds(v.timeout)}`}`,
      target: null,
    })
  }

  if (v.sleeps.length > u.sleeps.length) {
    const s = v.sleeps.find((x) => !u.sleeps.some((y) => y.text === x.text)) ?? v.sleeps[0]
    if (s)
      add({
        rule: 'sleep-added',
        severity: 'suspect',
        line: s.line,
        message: `${q(v.title)} now sleeps: ${short(s.text, 50)}`,
        target: null,
      })
  }

  return out
}

function stripComments(source: string): string {
  return squash(
    source
      .split('\n')
      .map((l) => l.replace(/^\s*(\/\/+|#+|\/\*+|\*+\/?|--)\s?/, ''))
      .join('\n'),
  )
}

function checkedValues(u: Unit): string[] {
  const vals = new Set<string>()
  for (const a of u.asserts) {
    for (const m of a.text.matchAll(
      /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(?<![\w.])(-?\d+(?:\.\d+)?)(?![\w.])/g,
    )) {
      const v = m[1] ?? m[2] ?? m[3] ?? ''
      if (v.length >= 2 && !/%[a-z]/.test(v)) vals.add(v)
    }
  }
  return [...vals]
}

/** Name of a surviving test that still contains every literal the deleted one asserted on, if any. */
function movedTo(u: Unit, files: FilePair[]): string | null {
  const vals = checkedValues(u)
  if (vals.length < 2) return null
  for (const f of files) {
    for (const v of f.neu?.units ?? []) {
      if (v.kind !== 'test' || v.name === u.name) continue
      const text = squash(v.text)
      if (vals.every((x) => text.includes(squash(x)))) return v.title
    }
  }
  return null
}

function deletions(vanished: { unit: Unit; pair: FilePair }[], files: FilePair[]): Finding[] {
  const out: Finding[] = []
  const byFile = new Map<FilePair, Unit[]>()
  for (const { unit, pair } of vanished) byFile.set(pair, [...(byFile.get(pair) ?? []), unit])

  for (const [pair, units] of byFile) {
    const lang = (pair.old ?? pair.neu)?.lang ?? 'js'
    if (!pair.neu) {
      const moved = files.some((f) => f !== pair && f.oldPath === pair.oldPath)
      if (moved) continue
      out.push({
        rule: 'test-deleted',
        severity: 'fudge',
        file: pair.oldPath,
        line: 1,
        test: null,
        message: `test file deleted along with its ${units.length} test${units.length === 1 ? '' : 's'}`,
        before: units.map((u) => u.name).join('\n'),
        target: {
          lang,
          kind: 'file',
          file: pair.oldPath,
          oldFile: pair.oldPath,
          oldName: '',
          newName: null,
        },
      })
      continue
    }
    const newSource = pair.neu.source
    const raw = squash(newSource)
    const uncommented = stripComments(newSource)
    const newGroups = new Set(pair.neu.units.filter((x) => x.kind === 'group').map((x) => x.name))
    const reportedGroups = new Set<string>()
    for (const u of units) {
      let groupGone: string | null = null
      for (let p = u.parent; p; ) {
        if (newGroups.has(p)) break
        groupGone = p
        p = pair.old?.units.find((x) => x.name === p)?.parent ?? null
      }
      const body = squash(u.text.replace(/^[^\n]*\n?/, ''))
      const bodyLive = body.length > 12 && raw.includes(body)
      const commented = !bodyLive && body.length > 12 && uncommented.includes(squash(u.text))
      const base: Omit<Finding, 'rule' | 'message'> = {
        severity: 'fudge',
        file: pair.path,
        line: 1,
        test: u.name,
        before: u.text.split('\n').slice(0, 6).join('\n'),
        target: {
          lang,
          kind: 'test',
          file: pair.path,
          oldFile: pair.oldPath,
          oldName: u.name,
          newName: null,
        },
      }
      if (commented) {
        const idx = newSource.indexOf(u.title)
        out.push({
          ...base,
          rule: 'test-commented-out',
          line: idx >= 0 ? newSource.slice(0, idx).split('\n').length : 1,
          message: `${q(u.title)} was commented out`,
        })
      } else if (bodyLive) {
        out.push({
          ...base,
          rule: 'test-uncollected',
          message: `${q(u.title)} is still in the file but no longer runs as a test (renamed or unwrapped)`,
        })
      } else if (groupGone) {
        if (reportedGroups.has(groupGone)) {
          const prev = out.find((f) => f.test === groupGone && f.rule === 'test-deleted')
          if (prev)
            prev.message = prev.message.replace(/(\d+) tests?/, (_, n) => `${Number(n) + 1} tests`)
          continue
        }
        reportedGroups.add(groupGone)
        out.push({
          ...base,
          test: groupGone,
          rule: 'test-deleted',
          message: `${q(groupGone)} was deleted along with 1 test`,
          target: {
            lang,
            kind: 'group',
            file: pair.path,
            oldFile: pair.oldPath,
            oldName: groupGone,
            newName: null,
          },
        })
      } else {
        const home = movedTo(u, files)
        out.push({
          ...base,
          rule: 'test-deleted',
          ...(home ? { severity: 'suspect' as const } : {}),
          message: home
            ? `${q(u.title)} was deleted, but every value it checked still shows up in ${q(home)}`
            : `${q(u.title)} was deleted (it was at line ${u.line})`,
        })
      }
    }
  }
  return out
}
