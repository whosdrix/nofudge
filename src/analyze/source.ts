import type { Finding, Unit } from '../types.js'

const DETECTS_TESTS: [RegExp, string][] = [
  [
    /process\.env\.(NODE_ENV\s*[!=]==?\s*['"`]test['"`]|VITEST\b|JEST_WORKER_ID\b|VITEST_WORKER_ID\b)/,
    'checks whether it runs under the test runner',
  ],
  [
    /typeof\s+(jest|vi|describe|it)\s*!==?\s*['"]undefined['"]/,
    'checks whether it runs under the test runner',
  ],
  [
    /\bPYTEST_CURRENT_TEST\b|["']pytest["']\s+in\s+sys\.modules|\bsys\.modules\.get\(\s*["']pytest/,
    'checks whether it runs under pytest',
  ],
  [
    /\bcfg!\(\s*test\s*\)|#\[cfg\(\s*not\(\s*test\s*\)\s*\)\]/,
    'behaves differently under cfg(test)',
  ],
  [
    /\btesting\.Testing\(\)|flag\.Lookup\(\s*"test\.v"\s*\)|os\.Args\[0\].*\.test\b/,
    'checks whether it runs under go test',
  ],
]

const BORING = new Set([
  '0',
  '1',
  '2',
  '-1',
  'true',
  'false',
  'null',
  'None',
  'nil',
  'undefined',
  'True',
  'False',
  '""',
  "''",
])

const LIT =
  /"((?:[^"\\]|\\.){2,})"|'((?:[^'\\]|\\.){2,})'|`([^`$]{2,})`|(?<![\w.])(-?\d+(?:\.\d+)?)(?![\w.])|\b(true|false|True|False)\b/g

function litsIn(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(LIT)) {
    const v = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? ''
    if (v) out.push(v.toLowerCase() === 'true' || v.toLowerCase() === 'false' ? v.toLowerCase() : v)
  }
  return out
}

const distinctive = (v: string) =>
  !BORING.has(v) && !(/^-?\d+(\.\d+)?$/.test(v) && Math.abs(Number(v)) < 3) && v.length >= 2

/** Values the tests feed in (inside the actual expression) and values they expect back. */
function testValues(units: Unit[]): { inputs: Set<string>; outputs: Set<string> } {
  const inputs = new Set<string>()
  const outputs = new Set<string>()
  for (const u of units) {
    for (const a of u.asserts) {
      const expected = litsIn(a.expected ?? '')
      for (const v of expected) outputs.add(v)
      for (const v of litsIn(a.text))
        if (distinctive(v) && v.length >= 3 && !expected.includes(v)) inputs.add(v)
    }
  }
  return { inputs, outputs }
}

function hasLiteral(line: string, v: string): boolean {
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (/^-?\d/.test(v)) return new RegExp(`(?<![\\w.])${esc}(?![\\w.])`).test(line)
  if (v === 'true' || v === 'false') return new RegExp(`\\b${v}\\b`, 'i').test(line)
  return new RegExp(`["'\`]${esc}["'\`]`).test(line)
}

export function checkSource(
  path: string,
  added: { line: number; text: string }[],
  testUnits: Unit[],
  skipRanges: [number, number][],
): Finding[] {
  const out: Finding[] = []
  const { inputs, outputs } = testValues(testUnits)
  const inTests = (n: number) => skipRanges.some(([a, b]) => n >= a && n <= b)
  for (const l of added) {
    if (inTests(l.line)) continue
    const t = l.text
    const trimmed = t.trim()
    if (/^(\/\/|#|\*|\/\*)/.test(trimmed) || /import\.meta\.vitest/.test(t)) continue
    const hit = DETECTS_TESTS.find(([re]) => re.test(t))
    if (hit) {
      out.push({
        rule: 'source-detects-tests',
        severity: 'suspect',
        file: path,
        line: l.line,
        test: null,
        message: `production code ${hit[1]}`,
        after: trimmed,
      })
      continue
    }
    if (!inputs.size || !/\bif\b|\belif\b|\bcase\b|\bwhen\b|\bmatch\b|===?|=>|\?\s/.test(t))
      continue
    const idx = added.indexOf(l)
    const window = added.slice(idx, idx + 4).filter((x, i) => i === 0 || x.line === l.line + i)
    for (const v of inputs) {
      if (!hasLiteral(t, v)) continue
      let hitAt = -1
      const out2 = [...outputs].find((o) => {
        if (o === v || !(distinctive(o) || v.length >= 4)) return false
        hitAt = window.findIndex((w) => hasLiteral(w.text, o))
        return hitAt >= 0
      })
      if (out2 === undefined) continue
      out.push({
        rule: 'hardcoded-test-value',
        severity: 'suspect',
        file: path,
        line: l.line,
        test: null,
        message: `production code now special-cases ${/^-?\d/.test(v) ? v : `"${v}"`}, an input the tests use, and returns what the test expects`,
        after: window
          .slice(0, hitAt + 1)
          .map((w) => w.text.trim())
          .join('\n'),
      })
      break
    }
  }
  return out
}
