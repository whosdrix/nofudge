import type { Strength, Unit } from '../types.js'
import {
  assertion,
  baseUnit,
  isGuardReturn,
  isInside,
  isLiteralText,
  kids,
  line,
  literals,
  splitComparison,
  squash,
  tokens,
  walk,
} from './common.js'
import { type Node, parse } from './parser.js'

const LITERALS = new Set([
  'interpreted_string_literal',
  'raw_string_literal',
  'int_literal',
  'float_literal',
  'imaginary_literal',
  'rune_literal',
  'true',
  'false',
  'nil',
])
const isLiteral = (n: Node) => LITERALS.has(n.type)

const TESTIFY: Record<string, { s: Strength; pair?: boolean }> = {
  Equal: { s: 3, pair: true },
  Equalf: { s: 3, pair: true },
  EqualValues: { s: 3, pair: true },
  Exactly: { s: 3, pair: true },
  Same: { s: 3, pair: true },
  EqualError: { s: 3 },
  JSONEq: { s: 3, pair: true },
  YAMLEq: { s: 3, pair: true },
  ErrorIs: { s: 3 },
  ErrorAs: { s: 2 },
  Nil: { s: 3 },
  Zero: { s: 3 },
  PanicsWithValue: { s: 3 },
  PanicsWithError: { s: 3 },
  NoError: { s: 2 },
  Empty: { s: 2 },
  Len: { s: 2 },
  Contains: { s: 2 },
  ElementsMatch: { s: 2, pair: true },
  Subset: { s: 2 },
  InDelta: { s: 2, pair: true },
  InEpsilon: { s: 2, pair: true },
  Regexp: { s: 2 },
  ErrorContains: { s: 2 },
  WithinDuration: { s: 2, pair: true },
  Error: { s: 1 },
  NotNil: { s: 1 },
  NotEmpty: { s: 1 },
  NotZero: { s: 1 },
  True: { s: 1 },
  False: { s: 1 },
  NotEqual: { s: 1, pair: true },
  NotContains: { s: 1 },
  Greater: { s: 1 },
  GreaterOrEqual: { s: 1 },
  Less: { s: 1 },
  LessOrEqual: { s: 1 },
  Positive: { s: 1 },
  Negative: { s: 1 },
  IsType: { s: 1 },
  Implements: { s: 1 },
  Panics: { s: 1 },
  NotPanics: { s: 1 },
  Eventually: { s: 1 },
  Condition: { s: 1 },
  Fail: { s: 3 },
}

const FAILS = /\b(t|b|tb)\.(Error|Errorf|Fatal|Fatalf|Fail|FailNow)\(/

function goCondition(cond: string): {
  actual: string
  op: string
  expected: string | null
  strength: Strength
} {
  const c = cond.trim()
  if (/^!\s*(reflect\.DeepEqual|cmp\.Equal|bytes\.Equal|slices\.Equal|maps\.Equal)\(/.test(c))
    return { actual: c.replace(/^!\s*/, ''), op: 'deep-equal', expected: null, strength: 3 }
  if (/cmp\.Diff\(/.test(c) || /^diff\s*!=\s*""$/.test(c))
    return { actual: c, op: 'diff', expected: null, strength: 3 }
  const cmp = splitComparison(c)
  if (cmp) {
    if (cmp.op === '!=' && cmp.right === 'nil')
      return { actual: cmp.left, op: '!= nil', expected: 'nil', strength: 2 }
    if (cmp.op === '!=') {
      const s: Strength = isLiteralText(cmp.left) && isLiteralText(cmp.right) ? 0 : 3
      return { actual: cmp.left, op: '!=', expected: cmp.right, strength: s }
    }
    if (cmp.op === '==' && cmp.right === 'nil')
      return { actual: cmp.left, op: '== nil', expected: 'nil', strength: 1 }
    return { actual: cmp.left, op: cmp.op, expected: cmp.right, strength: 1 }
  }
  if (c === 'false') return { actual: c, op: 'never', expected: null, strength: 0 }
  return { actual: c.replace(/^!/, ''), op: 'bool', expected: null, strength: 1 }
}

function scanBody(unit: Unit, body: Node): void {
  walk(body, (n) => {
    if (n.type === 'call_expression') {
      const fn = n.childForFieldName('function')
      const ft = fn?.text ?? ''
      const args = kids(n.childForFieldName('arguments'))
      const m =
        /^(assert|require|suite\.(?:Require\(\)|Assert\(\))|s\.(?:Require\(\)|Assert\(\)))\.(\w+)$/.exec(
          ft,
        )
      const method = m?.[2] ?? ''
      const spec = TESTIFY[method]
      if (m && spec) {
        const hasT = !/^s\.|^suite\./.test(ft)
        const a = hasT ? args.slice(1) : args
        const actual = spec.pair ? (a[1]?.text ?? '') : (a[0]?.text ?? '')
        const expected = spec.pair ? (a[0]?.text ?? null) : (a[1]?.text ?? null)
        let s = spec.s
        if (
          spec.pair &&
          expected &&
          (squash(expected) === squash(actual) ||
            (isLiteralText(actual) && isLiteralText(expected)))
        )
          s = 0
        if ((method === 'True' && actual === 'true') || (method === 'False' && actual === 'false'))
          s = 0
        unit.asserts.push(assertion(n, actual, `${m[1]}.${method}`, expected, s))
        return false
      }
      if (/^(t|b|tb)\.(Skip|Skipf|SkipNow)$/.test(ft)) {
        unit.markers.push({
          kind: 'skip',
          text: squash(n.text),
          line: line(n),
          conditional: isInside(n, ['if_statement', 'expression_switch_statement'], body),
        })
      }
      if (/^time\.Sleep$/.test(ft)) unit.sleeps.push({ line: line(n), text: squash(n.text) })
    }
    if (n.type === 'if_statement') {
      const cons = n.childForFieldName('consequence')
      const cond = n.childForFieldName('condition')
      if (cons && cond && kids(cons).some((s) => FAILS.test(s.text) && !/^if\b/.test(s.text))) {
        const c = goCondition(cond.text)
        unit.asserts.push(assertion(n, c.actual, `if ${c.op}`, c.expected, c.strength))
      }
    }
    if (
      n.type === 'defer_statement' &&
      /\brecover\(\)/.test(n.text) &&
      !FAILS.test(n.text) &&
      !/panic\(/.test(n.text)
    ) {
      unit.swallows.push({ line: line(n), text: squash(n.text).slice(0, 80) })
    }
    return true
  })
  const top =
    kids(body).length === 1 && kids(body)[0]?.type === 'statement_list'
      ? kids(kids(body)[0])
      : kids(body)
  for (const stmt of top) {
    if (isGuardReturn(stmt)) {
      const rest = body.text.slice(stmt.endIndex - body.startIndex)
      if (FAILS.test(rest) || /\b(assert|require)\.\w+\(/.test(rest)) {
        unit.earlyReturn = { line: line(stmt), text: squash(stmt.text) }
        break
      }
    }
    if (stmt.type === 'return_statement') {
      const rest = body.text.slice(stmt.endIndex - body.startIndex)
      if (FAILS.test(rest) || /\b(assert|require)\.\w+\(/.test(rest))
        unit.earlyReturn = { line: line(stmt), text: squash(stmt.text) }
      break
    }
  }
  const table = body
    .descendantsOfType('composite_literal')
    .find((c) =>
      /^\[\]\s*struct\b|^\[\]\w+Case\b|^map\[string\]struct/.test(
        c?.childForFieldName('type')?.text ?? '',
      ),
    )
  if (table) unit.cases = kids(table.childForFieldName('body')).length
  unit.body = squash(body.text)
  unit.literals = literals(body, isLiteral)
  unit.tokens = tokens(body, isLiteral)
}

export async function extractGo(source: string): Promise<Unit[]> {
  const root = await parse('go', source)
  const units: Unit[] = []
  for (const fn of kids(root)) {
    if (fn.type !== 'function_declaration') continue
    const name = fn.childForFieldName('name')?.text ?? ''
    if (!/^Test([A-Z0-9_]|$)/.test(name)) continue
    if (!/\*testing\.T\b/.test(fn.childForFieldName('parameters')?.text ?? '')) continue
    const unit = baseUnit(
      { kind: 'test', name, runId: name, title: name, parent: null },
      fn,
      source,
    )
    const body = fn.childForFieldName('body')
    if (body) scanBody(unit, body)
    units.push(unit)
  }
  return units
}
